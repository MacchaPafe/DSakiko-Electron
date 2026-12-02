import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { planCleanup } from './cleanup-plan.mjs'
import {
  cdnKey,
  channels,
  checksum,
  githubArchives,
  graceMs,
  indexPaths,
  isLegacyBeta,
  readAppcast,
  readWindowsIndex,
  releaseAsset
} from './retention.mjs'
import {
  deleteObject,
  getObject,
  head,
  listObjects,
  putObject,
  releaseVersion,
  required
} from './storage.mjs'

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      dispatch: { type: 'boolean' },
      abandon: { type: 'string' }
    }
  })
  const { apply, dispatch, abandon } = values
  if (abandon && !/^\d+-\d+$/.test(abandon)) throw new Error('候选编号应形如运行编号-尝试次数。')
  if (dispatch) {
    const args = ['workflow', 'run', 'cleanup-release.yml', '-f', `apply=${Boolean(apply)}`]
    if (abandon) args.push('-f', `abandon=${abandon}`)
    execFileSync('gh', args, { stdio: 'inherit' })
  } else {
    if (apply && process.env.GITHUB_ACTIONS !== 'true')
      throw new Error('请用 --dispatch --apply 在发布队列中执行实际删除。')
    const work = await mkdtemp(join(tmpdir(), 'dsakiko-cleanup-'))
    try {
      await cleanup({
        work,
        apply,
        abandon,
        base: required('DSAKIKO_UPDATE_CDN_URL'),
        repository: required('GITHUB_REPOSITORY')
      })
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
}

const r2 = { deleteObject, getObject, head, listObjects, putObject }

/**
 * @param {object} options 操作范围、储存端和核验入口。
 * @returns {Promise<void>} 打印计划，并在发布队列中按需执行。
 */
export async function cleanup({
  work,
  apply,
  abandon,
  base,
  repository,
  store = r2,
  transport = fetch,
  archive = githubArchives(repository),
  now = Date.now(),
  report = console.log
}) {
  const { deleteObject, getObject, head, listObjects, putObject } = store
  const githubBase = `https://raw.githubusercontent.com/${repository}/refs/heads/update-index/`
  const file = join(work, 'download')
  async function read(key) {
    if (!(await getObject(key, file))) return null
    return readFile(file, 'utf8')
  }
  const ledgerSource = await read('published.json')
  const ledger = JSON.parse(ledgerSource ?? 'null')
  // 冒烟对象按运行编号独占目录，不参与正式资产回收或版本占用。
  const listed = listObjects('candidates/')
  const smokeMarkers = listed.filter(({ Key }) => /^candidates\/\d+-\d+\/smoke\.json$/.test(Key))
  const smokeIds = new Set()
  for (const marker of smokeMarkers) {
    const id = marker.Key.split('/')[1]
    smokeIds.add(id)
    const prefix = `candidates/${id}/`
    const objects = listed.filter(({ Key }) => Key.startsWith(prefix))
    if (
      id === ledger?.latest?.candidate ||
      id === ledger?.pending ||
      objects.some(({ Key }) => Key === prefix + 'candidate.json')
    )
      throw new Error(`冒烟候选 ${id} 与发布记录冲突。`)
    const created = Date.parse(marker.LastModified)
    if (!Number.isFinite(created)) throw new Error(`冒烟候选 ${id} 的时间无效。`)
    if (abandon ? abandon !== id : now - created < graceMs) continue
    // 标记最后删除；清理中断后可以按同一个编号重试。
    const removing = [...objects.filter(({ Key }) => Key !== marker.Key), marker]
    report(
      JSON.stringify({
        mode: apply ? 'apply' : 'preview',
        smoke: id,
        remove: removing.map(({ Key }) => Key)
      })
    )
    if (apply) for (const { Key } of removing) deleteObject(Key)
  }
  if (smokeIds.has(abandon)) return
  const candidateObjects = listed.filter(({ Key }) => !smokeIds.has(Key.split('/')[1]))

  if (ledger?.pending || !ledger?.latest || !ledger.channels) {
    report('跳过回收，等待已发布渠道账本就绪且发布完成。')
    return
  }
  const protectedKeys = new Set()
  const fullPackages = new Set()
  const latestZip = releaseAsset(ledger.latest.zip)
  if (
    !latestZip ||
    latestZip.kind !== 'zip' ||
    latestZip.version !== ledger.latest.version ||
    !/^\d+-\d+$/.test(ledger.latest.candidate) ||
    head(ledger.latest.zip)?.Metadata?.sha256 !== ledger.latest.zipHash
  )
    throw new Error('发布账本的差分底本无法核验。')
  protectedKeys.add(ledger.latest.zip)

  function protect(url) {
    const key = cdnKey(url, base)
    if (key) protectedKeys.add(key)
    return key
  }

  async function publicIndex(url) {
    const response = await transport(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    })
    if (response.status === 404) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok) throw new Error(`线上索引 ${url} 请求失败（HTTP ${response.status}）。`)
    const text = await response.text()
    if (text.length > 8 * 1024 * 1024) throw new Error(`线上索引 ${url} 过大。`)
    return text
  }

  const observed = new Map()
  async function readPublicChannel(channel, origin, hashes) {
    const urls = indexPaths(channel).map((path) => new URL(path, origin).href)
    const [macSource, windowsSource] = await Promise.all(urls.map(publicIndex))
    observed.set(urls[0], macSource === null ? null : checksum(macSource))
    observed.set(urls[1], windowsSource === null ? null : checksum(windowsSource))
    const expected = ledger.channels[channel]
    // 稳定渠道在内测期可以尚未建立，其余索引缺失一律中止。
    if (expected === null && macSource === null && windowsSource === null) return null
    if (
      !expected ||
      macSource === null ||
      windowsSource === null ||
      (hashes && (observed.get(urls[0]) !== hashes[0] || observed.get(urls[1]) !== hashes[1]))
    )
      throw new Error(`${channel} 线上索引与发布账本不一致，跳过回收。`)
    const mac = readAppcast(macSource)
    const windows = readWindowsIndex(windowsSource)
    if (mac.version !== expected.version || windows.version !== expected.version)
      throw new Error(`${channel} 索引版本不一致。`)
    for (const url of mac.urls) protect(url)
    protect(windows.target)
    return { mac, windows }
  }

  for (const channel of channels) {
    if (!Object.hasOwn(ledger.channels, channel)) throw new Error(`发布账本缺少 ${channel}。`)
    const expected = ledger.channels[channel]
    if (expected && (!Array.isArray(expected.hashes) || expected.hashes.length !== 2))
      throw new Error(`${channel} 缺少 R2 索引摘要。`)
    const online = await readPublicChannel(channel, base, expected?.hashes)
    const mirrored = await readPublicChannel(channel, githubBase, expected?.githubHashes)
    if (!online) continue
    const { mac, windows } = online
    const zip = protect(mac.target)
    const exe = protect(windows.target)
    if (
      releaseAsset(zip ?? '')?.version !== expected.version ||
      releaseAsset(zip ?? '')?.kind !== 'zip' ||
      releaseAsset(exe ?? '')?.version !== expected.version ||
      releaseAsset(exe ?? '')?.kind !== 'exe'
    )
      throw new Error(`${channel} 目标完整包地址与版本不符。`)
    const dmg = zip.replace(/\.zip$/, '.dmg')
    const blockmap = exe + '.blockmap'
    const githubReleasePrefix = `https://github.com/${repository}/releases/download/desktop-v${expected.version}/`
    if (
      mirrored.mac.target !== githubReleasePrefix + releaseAsset(zip).name ||
      mirrored.windows.target !== githubReleasePrefix + releaseAsset(exe).name
    )
      throw new Error(`${channel} 的 GitHub 目标包地址与版本不符。`)
    protectedKeys.add(dmg)
    protectedKeys.add(blockmap)
    for (const key of [zip, exe, dmg, blockmap]) fullPackages.add(key)
  }
  if (!Object.values(ledger.channels).some((entry) => entry?.version === latestZip.version))
    throw new Error('账本的最新版本没有可用渠道。')

  const records = candidateObjects.filter(({ Key }) =>
    /^candidates\/\d+-\d+\/candidate\.json$/.test(Key)
  )
  const expired = []
  const expiredCandidateAssets = new Set()
  let abandonKey = null
  if (abandon && !records.some(({ Key }) => Key === `candidates/${abandon}/candidate.json`))
    throw new Error(`找不到候选 ${abandon}。`)

  for (const { Key, LastModified } of records) {
    const id = Key.split('/')[1]
    const prefix = `candidates/${id}/`
    const record = JSON.parse((await read(Key)) ?? 'null')
    if (
      !record ||
      !Array.isArray(record.assets) ||
      !record.assets.length ||
      !Array.isArray(record.indices) ||
      !record.indices.length ||
      !Number.isFinite(Date.parse(LastModified))
    )
      throw new Error(`候选 ${id} 记录无法完整读取。`)
    const version = releaseVersion(record.version)
    const candidateKeys = new Set(record.assets.map(({ key }) => key))
    for (const asset of record.assets)
      if (releaseAsset(asset.key)?.version !== version || !/^[a-f0-9]{64}$/.test(asset.sha256))
        throw new Error(`候选 ${id} 的资源路径或摘要无效。`)
    if (abandon === id) {
      if (id === ledger.latest.candidate || (await archive(version)))
        throw new Error(`候选 ${id} 已进入发布流程或已发布。`)
      abandonKey = prefix + 'abandoned.json'
    }
    const abandoned =
      abandon === id || candidateObjects.some(({ Key }) => Key === prefix + 'abandoned.json')
    if (abandoned || isLegacyBeta(version, ledger) || now - Date.parse(LastModified) >= graceMs) {
      for (const asset of record.assets) expiredCandidateAssets.add(asset.key)
      if (id !== ledger.latest.candidate)
        expired.push(
          ...candidateObjects.filter(
            ({ Key }) => Key.startsWith(prefix) && Key !== prefix + 'abandoned.json'
          )
        )
      continue
    }
    for (const asset of record.assets) {
      if (head(asset.key)?.Metadata?.sha256 !== asset.sha256)
        throw new Error(`候选 ${id} 的资源无法核验。`)
      protectedKeys.add(asset.key)
    }
    const expectedPaths = (version.includes('-') ? ['beta'] : channels).flatMap(indexPaths)
    if (
      record.indices.length !== expectedPaths.length * 2 ||
      new Set(record.indices.map(({ key }) => key)).size !== record.indices.length
    )
      throw new Error(`候选 ${id} 的索引不完整。`)
    for (const index of record.indices) {
      if (
        !['cdn', 'github'].includes(index.mirror) ||
        index.key !== prefix + index.mirror + '/' + index.path ||
        !expectedPaths.includes(index.path)
      )
        throw new Error(`候选 ${id} 的索引路径不匹配。`)
      const text = await read(index.key)
      if (!text || checksum(text) !== index.sha256) throw new Error(`候选 ${id} 的索引无法核验。`)
      const mac = index.path.endsWith('.xml')
      const feed = mac ? readAppcast(text) : readWindowsIndex(text)
      if (feed.version !== version) throw new Error(`候选 ${id} 的索引目标版本不符。`)
      const target = protect(feed.target)
      if (
        index.mirror === 'cdn' &&
        (!candidateKeys.has(target) || releaseAsset(target).kind !== (mac ? 'zip' : 'exe'))
      )
        throw new Error(`候选 ${id} 缺少索引引用的完整包。`)
      if (mac) for (const url of feed.urls) protect(url)
    }
  }
  const recorded = new Set(records.map(({ Key }) => Key.split('/')[1]))
  for (const object of candidateObjects) {
    const id = object.Key.split('/')[1]
    if (
      /^\d+-\d+$/.test(id) &&
      id !== ledger.latest.candidate &&
      !recorded.has(id) &&
      now - Date.parse(object.LastModified) >= graceMs
    )
      expired.push(object)
  }

  // 发布资产先上传后写候选记录。上限只识别当前流水线登记过的孤立上传。
  const reserved = new Set(
    listObjects('release-versions/').map(({ Key }) => {
      const [, version, name] = Key.split('/')
      if (!name?.endsWith('.json')) return null
      const asset = name.slice(0, -5)
      return asset.includes('-macos-')
        ? `assets/macos-arm64/${version}/${asset}`
        : `assets/windows-x64/${asset}`
    })
  )
  const objects = [...listObjects('assets/macos-arm64/'), ...listObjects('assets/windows-x64/')]
  const plan = await planCleanup({
    ledger,
    objects,
    protectedKeys,
    expiredCandidateAssets,
    reserved,
    archive,
    now,
    archivedHash: async (key) => head(key)?.Metadata?.sha256
  })
  const metadata = expired.map(({ Key, Size }) => ({
    key: Key,
    size: Size,
    reason: '候选记录已到期或作废'
  }))
  // 优先删除候选声明，防止部分执行失败后的候选继续接受提升。
  metadata.sort(
    (a, b) => Number(b.key.endsWith('/candidate.json')) - Number(a.key.endsWith('/candidate.json'))
  )
  const removing = [...plan.remove, ...metadata]
  const bytes = removing.reduce((sum, item) => sum + item.size, 0)
  report(
    JSON.stringify(
      { mode: apply ? 'apply' : 'preview', bytes, remove: removing, kept: plan.kept },
      null,
      2
    )
  )
  if (!apply || (!removing.length && !abandonKey)) return

  for (const key of fullPackages) {
    const object = head(key)
    const { name, version } = releaseAsset(key)
    const mirror = await archive(version)
    const response = await transport(new URL(key, base), {
      method: 'HEAD',
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    })
    if (
      !object?.Metadata?.sha256 ||
      mirror?.get(name) !== `sha256:${object.Metadata.sha256}` ||
      !response.ok ||
      Number(response.headers.get('content-length')) !== object.ContentLength
    )
      throw new Error(`当前渠道的完整包尚未通过下载检查 ${key}。`)
  }
  if ((await read('published.json')) !== ledgerSource)
    throw new Error('发布账本已变化，请重新检查。')
  for (const [url, hash] of observed) {
    const source = await publicIndex(url)
    if ((source === null ? null : checksum(source)) !== hash)
      throw new Error(`更新索引已变化 ${url}。`)
  }
  if (abandonKey) {
    await writeFile(file, JSON.stringify({ abandonedAt: now }))
    await putObject(abandonKey, file, false)
  }
  for (const { key } of removing) deleteObject(key)
  // 作废标记只在执行完全成功后回收，便于失败后延续原决定。
  for (const { Key } of candidateObjects) {
    if (
      Key.endsWith('/abandoned.json') &&
      expired.some((entry) => entry.Key === Key.replace('abandoned.json', 'candidate.json'))
    )
      deleteObject(Key)
  }
  if (abandonKey) deleteObject(abandonKey)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main()
