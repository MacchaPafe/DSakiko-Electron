import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, sign } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import {
  compareVersion,
  digest,
  getObject,
  json,
  putObject,
  releaseVersion,
  required
} from './storage.mjs'
import {
  cdnKey,
  githubArchives,
  mapEnclosureUrls,
  readExistingChannels,
  readWindowsIndex,
  relocateHistoricalZips,
  reserveAsset
} from './retention.mjs'

const version = releaseVersion(process.argv[2])
const notesFile = resolve('docs', 'release-notes', version + '.md')
let releaseNotes
try {
  releaseNotes = (await readFile(notesFile, 'utf8')).trim() || undefined
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const build = required('DSAKIKO_MAC_BUILD_NUMBER')
const candidateId = required('CANDIDATE_ID')
const repository = required('GITHUB_REPOSITORY')
const revision = required('RELEASE_REVISION')
const cdn = required('DSAKIKO_UPDATE_CDN_URL')
const macTool = resolve('node_modules/electron-sparkle-updater/native/vendor/bin')
const historyTool = resolve(
  'node_modules/electron-sparkle-updater/native/scripts/appcast-history.py'
)
const files = resolve(process.argv[3])
const stamp = await mkdtemp(join(tmpdir(), 'dsakiko-release-'))
const beta = version.includes('-')
const channels = beta ? ['beta'] : ['beta', 'stable']
const smokeOnly = process.env.DSAKIKO_SMOKE_ONLY === 'true'
const candidatePrefix = `candidates/${candidateId}/`
const assetPrefix = smokeOnly ? candidatePrefix : ''
const resetBetaHistory = process.env.DSAKIKO_RESET_BETA_HISTORY === 'true'
const ghAssets = (value) => `https://github.com/${repository}/releases/download/desktop-v${value}/`
const archive = githubArchives(repository)

function sparkle(args) {
  const [command, ...parameters] = args
  execFileSync(join(macTool, command), ['--ed-key-file', '-', ...parameters], {
    input: required('DSAKIKO_SPARKLE_PRIVATE_KEY') + '\n',
    stdio: ['pipe', 'inherit', 'inherit']
  })
}

async function windowsManifest(file, url, key) {
  const payload = Buffer.from(
    JSON.stringify({
      version,
      releaseNotes,
      files: [
        {
          url,
          size: (await stat(file)).size,
          sha512: await digest(file, 'sha512', 'base64')
        }
      ]
    })
  )
  return {
    payload: payload.toString('base64'),
    signature: sign(null, payload, key).toString('base64')
  }
}

try {
  if (resetBetaHistory && version !== '0.1.0-beta.4')
    throw new Error('测试期历史重置仅适用于 0.1.0-beta.4。')
  if (
    !/^\d+$/.test(build) ||
    !/^\d+-\d+$/.test(candidateId) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !cdn.endsWith('/')
  )
    throw new Error('候选编号、源提交或 CDN URL 配置有误。')
  const ledger = join(stamp, 'published.json')
  const previous = (await getObject('published.json', ledger)) ? await json(ledger) : {}
  if (previous.pending) throw new Error(`请先完成候选 ${previous.pending} 的发布。`)
  if (
    previous.latest &&
    (compareVersion(version, previous.latest.version) <= 0 ||
      Number(build) <= Number(previous.latest.build))
  )
    throw new Error('候选版本与 macOS 构建号必须高于已发布版本。')
  const previousChannels = previous.channels ?? (await readExistingChannels(stamp))
  const active = new Set([version])
  if (beta && previousChannels.stable) active.add(previousChannels.stable.version)

  const macDir = join(stamp, 'mac')
  await mkdir(macDir)
  const macZip = `dsakiko-next-${version}-macos-arm64.zip`
  const macDmg = `dsakiko-next-${version}-macos-arm64.dmg`
  const windowsExe = `dsakiko-next-${version}-windows-x64-setup.exe`
  const windowsPrefix = assetPrefix + 'assets/windows-x64/'
  const macPrefix = `${assetPrefix}assets/macos-arm64/${version}/`
  await copyFile(join(files, macZip), join(macDir, macZip))
  if (previous.latest && !resetBetaHistory) {
    const key = previous.latest.zip
    if (!(await getObject(key, join(macDir, basename(key)))))
      throw new Error(`缺少上一版 macOS 归档 ${key}。`)
    if ((await digest(join(macDir, basename(key)))) !== previous.latest.zipHash)
      throw new Error('上一版 macOS 归档校验失败。')
  }
  if (releaseNotes) await writeFile(join(macDir, basename(macZip, '.zip') + '.md'), releaseNotes)
  sparkle([
    'generate_appcast',
    '--versions',
    build,
    '--maximum-versions',
    '1',
    '--maximum-deltas',
    '1',
    '--delta-compression',
    'lzfse',
    '--download-url-prefix',
    new URL(macPrefix, cdn).href,
    '--embed-release-notes',
    macDir
  ])

  const assets = []
  let newestAppcast = await readFile(join(macDir, 'appcast.xml'), 'utf8')
  async function stageAsset(file, directory) {
    const name = basename(file)
    const key = directory + name
    if (!smokeOnly) await reserveAsset(stamp, key, file)
    await putObject(key, file, !smokeOnly)
    assets.push({ name, key, sha256: await digest(file) })
  }
  if (smokeOnly) {
    // 先登记这次运行，使上传中断后的对象也能按编号完整回收。
    const marker = join(stamp, 'smoke.json')
    await writeFile(marker, JSON.stringify({ version, build, revision }))
    await putObject(candidatePrefix + 'smoke.json', marker, false)
  }
  await stageAsset(join(files, macZip), macPrefix)
  await stageAsset(join(files, macDmg), macPrefix)
  const deltas = (await readdir(macDir)).filter((file) => file.endsWith('.delta'))
  if (deltas.length > 1 || (deltas.length && !previous.latest))
    throw new Error('本次候选产生了非预期的 macOS 差分。')
  for (const file of deltas) {
    // Sparkle 用应用显示名生成差分文件名。GitHub 可能改写其中的字符，双源统一使用 ASCII 名称。
    const filename = `dsakiko-${version}-macos-arm64-from-${previous.latest.build}.delta`
    const base = new URL(macPrefix, cdn)
    const oldUrl = new URL(file, base).href
    const renamed = mapEnclosureUrls(newestAppcast, (url) =>
      url === oldUrl ? new URL(filename, base).href : url
    )
    if (renamed === newestAppcast) throw new Error('appcast 缺少生成的差分地址。')
    newestAppcast = renamed
    await rename(join(macDir, file), join(macDir, filename))
    await stageAsset(join(macDir, filename), macPrefix)
  }
  await stageAsset(join(files, windowsExe), windowsPrefix)
  await stageAsset(join(files, windowsExe + '.blockmap'), windowsPrefix)

  const key = createPrivateKey({
    key: Buffer.from(required('DSAKIKO_WINDOWS_UPDATE_PRIVATE_KEY'), 'base64'),
    format: 'der',
    type: 'pkcs8'
  })
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    publicKey !== required('DSAKIKO_WINDOWS_UPDATE_PUBLIC_KEY')
  )
    throw new Error('Windows 更新签名密钥与安装包公钥不符。')
  async function channelAppcast(channel) {
    const history = join(stamp, `history-${channel}`)
    const historyEntry = join(history, '00')
    await mkdir(historyEntry, { recursive: true })
    const oldFeed = join(historyEntry, 'appcast.xml')
    if (!resetBetaHistory && (await getObject(`${channel}/macos-arm64/appcast.xml`, oldFeed)))
      sparkle(['sign_update', '--verify', oldFeed])
    const appcast = join(stamp, `appcast-${channel}.xml`)
    await writeFile(appcast, newestAppcast)
    execFileSync(
      'python3',
      [historyTool, 'merge', appcast, '--history-dir', history, '--history', smokeOnly ? '1' : '6'],
      { stdio: 'inherit' }
    )
    const merged = await readFile(appcast, 'utf8')
    // Sparkle 用上一版条目选择直接差分；测试索引保留其原始地址。
    if (smokeOnly) return merged
    return relocateHistoricalZips(merged, cdn, active, ghAssets, archive)
  }

  const indices = []
  const copiedBlockmaps = new Set()
  for (const channel of channels) {
    const baseVersion = previousChannels[channel]?.version
    if (smokeOnly && baseVersion && !copiedBlockmaps.has(baseVersion)) {
      // Windows 按新安装器的 URL 替换版本号来查找旧 blockmap，旧包可能用过不同的文件名前缀。
      const index = join(stamp, 'previous-windows.json')
      if (!(await getObject(`${channel}/windows-x64/update.json`, index)))
        throw new Error(`缺少 ${channel} 渠道已发布的 Windows 索引。`)
      const old = readWindowsIndex(await readFile(index, 'utf8'))
      const exe = cdnKey(old.target, cdn)
      const map = join(stamp, windowsExe.replace(version, baseVersion) + '.blockmap')
      if (
        !exe?.endsWith('.exe') ||
        old.version !== baseVersion ||
        !(await getObject(exe + '.blockmap', map))
      )
        throw new Error(`无法准备 ${baseVersion} 的 Windows 差分底本。`)
      await putObject(windowsPrefix + basename(map), map, false)
      copiedBlockmaps.add(baseVersion)
    }
    const source = await channelAppcast(channel)
    const prefix = new URL('assets/macos-arm64/', cdn).href
    for (const mirror of smokeOnly ? ['cdn'] : ['cdn', 'github']) {
      const macKey = `${channel}/macos-arm64/appcast.xml`
      const winKey = `${channel}/windows-x64/update.json`
      const localAppcast = join(stamp, `${mirror}-${channel}.xml`)
      const body =
        mirror === 'cdn'
          ? source
          : mapEnclosureUrls(source, (url) => {
              if (!url.startsWith(prefix)) return url
              const [assetVersion, name] = url.slice(prefix.length).split('/')
              return ghAssets(releaseVersion(assetVersion)) + name
            })
      await writeFile(localAppcast, body)
      sparkle(['sign_update', localAppcast])
      const localUpdate = join(stamp, `${mirror}-${channel}.json`)
      const windowsBase = mirror === 'cdn' ? new URL(windowsPrefix, cdn).href : ghAssets(version)
      await writeFile(
        localUpdate,
        JSON.stringify(
          await windowsManifest(join(files, windowsExe), windowsBase + windowsExe, key)
        )
      )
      for (const [path, file] of [
        [macKey, localAppcast],
        [winKey, localUpdate]
      ]) {
        const object = `${candidatePrefix}${mirror}/${path}`
        await putObject(object, file, !smokeOnly)
        indices.push({ mirror, path, key: object, sha256: await digest(file) })
      }
    }
  }

  if (!smokeOnly) {
    const record = join(stamp, 'candidate.json')
    await writeFile(
      record,
      JSON.stringify(
        {
          version,
          build,
          revision,
          releaseNotes,
          beta,
          resetBetaHistory,
          assets,
          indices,
          expected: previous.latest?.version ?? null,
          zip: macPrefix + macZip,
          zipHash: await digest(join(files, macZip))
        },
        null,
        2
      )
    )
    await putObject(candidatePrefix + 'candidate.json', record)
  }
  const preview = new URL(`candidates/${candidateId}/cdn/`, cdn)
  const summary = [
    `${smokeOnly ? '仅供冒烟测试' : '发布候选'} ${candidateId}`,
    `CDN 测试索引 ${preview}`,
    '',
    ...assets.map(({ name, key }) => `- [${name}](${new URL(key, cdn)})`)
  ]
  console.log(summary.join('\n'))
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n', { flag: 'a' })
} finally {
  await rm(stamp, { recursive: true, force: true })
}
