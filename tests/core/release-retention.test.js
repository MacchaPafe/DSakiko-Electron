import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { load } from 'cheerio'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { cleanup } from '../../scripts/release/cleanup.mjs'
import { planCleanup } from '../../scripts/release/cleanup-plan.mjs'
import {
  cdnKey,
  checksum,
  commitRelease,
  graceMs,
  indexPaths,
  mapEnclosureUrls,
  readAppcast,
  readWindowsIndex,
  releaseAsset
} from '../../scripts/release/retention.mjs'

const sha = 'a'.repeat(64)
const now = Date.UTC(2026, 10, 30)
const archiveKey = (version, extension = 'zip', prefix = 'dsakiko') =>
  `assets/macos-arm64/${version}/${prefix}-${version}-macos-arm64.${extension}`
const installerKey = (version, extension = 'exe', prefix = 'dsakiko') =>
  `assets/windows-x64/${prefix}-${version}-windows-x64-setup.${extension}`

function candidate(version, resetBetaHistory = false) {
  const beta = version.includes('-')
  return {
    version,
    beta,
    resetBetaHistory,
    build: '9',
    zip: archiveKey(version),
    zipHash: sha,
    indices: (beta ? ['beta'] : ['stable', 'beta']).flatMap((channel) =>
      indexPaths(channel).flatMap((path) =>
        ['cdn', 'github'].map((mirror) => ({ mirror, path, sha256: sha }))
      )
    )
  }
}

test('切换镜像只改安装包地址，保留 Markdown 中引用的同一个 URL', () => {
  const url = 'https://cdn.example/installer'
  const example = `url="${url}"`
  const xml = `<rss><channel><item><description>${example}</description><enclosure ${example}/></item></channel></rss>`
  const result = mapEnclosureUrls(xml, () => 'https://github.example/installer')
  const $ = load(result, { xml: true })
  expect($('description').text()).toBe(example)
  expect($('enclosure').attr('url')).toBe('https://github.example/installer')
})

test('完整包离开最后一个在线渠道时才记录退役时间', () => {
  const start = { channels: { stable: null, beta: null } }
  const stable = commitRelease(start, candidate('0.1.0'), '1-1', now)
  const beta = commitRelease(stable, candidate('0.1.1-beta.1'), '2-1', now + 1)
  expect(beta.channels.stable.version).toBe('0.1.0')
  expect(beta.retired).toEqual({})
  const next = commitRelease(beta, candidate('0.1.1'), '3-1', now + 2)
  expect(next.retired).toEqual({ '0.1.0': now + 2, '0.1.1-beta.1': now + 2 })
  expect(next.channels.beta.githubHashes).toEqual([sha, sha])
  expect(next.channels.stable.version).toBe('0.1.1')
})

test('只规划已验证的退役文件，保护差分、实时引用和哈希不符的附件', async () => {
  const old = '0.1.0-beta.3'
  const active = '0.1.0-beta.4'
  const younger = '0.1.0-beta.5'
  const retired = '0.1.0-beta.6'
  const file = (Key) => ({ Key, Size: 32, LastModified: new Date(now - graceMs * 2).toISOString() })
  const blockmap = installerKey(old, 'exe.blockmap')
  const legacy = archiveKey(old)
  const mismatch = installerKey(old)
  const live = archiveKey(active)
  const expiredCandidate = installerKey(younger)
  const held = archiveKey(younger)
  const aged = archiveKey(retired)
  const mirror = new Map([
    [releaseAsset(legacy).name, 'sha256:' + sha],
    [releaseAsset(mismatch).name, 'sha256:' + 'b'.repeat(64)],
    [releaseAsset(blockmap).name, 'sha256:' + sha],
    [releaseAsset(aged).name, 'sha256:' + sha]
  ])
  const result = await planCleanup({
    ledger: {
      retired: { [old]: now, [retired]: now - graceMs + 1 },
      betaReset: '3-1'
    },
    objects: [
      legacy,
      mismatch,
      blockmap,
      live,
      expiredCandidate,
      held,
      aged,
      'builtin-characters/manifest.json'
    ].map(file),
    protectedKeys: new Set([live, held]),
    expiredCandidateAssets: new Set([expiredCandidate, held]),
    reserved: new Set(),
    archive: async (version) => (version === younger ? null : mirror),
    archivedHash: async () => sha,
    now
  })
  expect(result.remove.map(({ key }) => key)).toEqual([legacy, expiredCandidate])
  expect(result.kept.map(({ key }) => key)).toEqual([mismatch, blockmap, live, held, aged])
})

test('保留 GitHub 归档验证失败的旧包，宽限期从退休时刻计算', async () => {
  const version = '0.1.1'
  const key = archiveKey(version)
  const args = {
    ledger: { retired: { [version]: now } },
    objects: [{ Key: key, LastModified: new Date(now - graceMs).toISOString(), Size: 45 }],
    protectedKeys: new Set(),
    expiredCandidateAssets: new Set(),
    reserved: new Set(),
    archive: async () => new Map([[releaseAsset(key).name, 'sha256:' + sha]]),
    archivedHash: async () => sha
  }
  expect((await planCleanup({ ...args, now: now + graceMs - 1 })).remove).toEqual([])
  expect((await planCleanup({ ...args, now: now + graceMs })).remove[0].key).toBe(key)
  expect(
    (
      await planCleanup({
        ...args,
        now: now + graceMs,
        archive: async () => null
      })
    ).remove
  ).toEqual([])
})

test('解析 Sparkle 多段差分与 Windows 目标并仅保留属于 CDN 的键', () => {
  const base = 'https://cdn.example/'
  const version = '0.1.0-beta.5'
  const historical = 'https://github.com/example/releases/old.zip'
  const delta = 'assets/macos-arm64/0.1.0-beta.5/dsakiko-0.1.0-beta.5-macos-arm64-from-8.delta'
  const xml = `<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel>
   <item><sparkle:shortVersionString>${version}</sparkle:shortVersionString><enclosure url="${base + archiveKey(version)}"/><sparkle:deltas><enclosure url="${base + delta}"/></sparkle:deltas></item>
   <item><sparkle:shortVersionString>0.1.0-beta.4</sparkle:shortVersionString><enclosure url="${historical}"/></item>
  </channel></rss>`
  const mac = readAppcast(xml)
  expect(mac.version).toBe(version)
  expect(mac.urls.map((url) => cdnKey(url, base))).toEqual([archiveKey(version), delta, null])
  const target = base + installerKey(version)
  const payload = Buffer.from(JSON.stringify({ version, files: [{ url: target }] })).toString(
    'base64'
  )
  expect(readWindowsIndex(JSON.stringify({ payload, signature: 'test' }))).toEqual({
    version,
    target
  })
  expect(() => cdnKey(base + 'builtin-characters/manifest.json', base)).toThrow('未知的 CDN 资产')
})

async function cleanupFixture(run) {
  const work = await mkdtemp(join(tmpdir(), 'dsakiko-cleanup-test-'))
  try {
    const repository = 'example/desktop'
    const base = 'https://cdn.example/'
    const githubBase = `https://raw.githubusercontent.com/${repository}/refs/heads/update-index/`
    const latest = '0.1.0-beta.5'
    const old = '0.1.0-beta.3'
    const missingMirror = archiveKey(old, 'dmg')
    const nextZip = archiveKey(latest, 'zip', 'dsakiko-next')
    const nextInstaller = installerKey(latest, 'exe', 'dsakiko-next')
    const latestKeys = [
      nextZip,
      nextZip.replace(/\.zip$/, '.dmg'),
      nextInstaller,
      nextInstaller + '.blockmap'
    ]
    const oldKeys = [
      archiveKey(old),
      missingMirror,
      installerKey(old),
      installerKey(old, 'exe.blockmap')
    ]
    const apiAssets = (keys) =>
      new Map(keys.map((key) => [releaseAsset(key).name, 'sha256:' + sha]))
    const current = new Set(latestKeys)
    const publicIndices = new Map()
    const ledger = {
      latest: { version: latest, candidate: '9-1', zip: nextZip, zipHash: sha },
      channels: { stable: null, beta: { version: latest } },
      betaReset: '8-1',
      retired: { [old]: now }
    }
    for (const [origin, assetBase, keyOf] of [
      [base, base, 'hashes'],
      [
        githubBase,
        `https://github.com/${repository}/releases/download/desktop-v${latest}/`,
        'githubHashes'
      ]
    ]) {
      const url = (key) => assetBase + (origin === base ? key : releaseAsset(key).name)
      const mac = `<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:shortVersionString>${latest}</sparkle:shortVersionString><enclosure url="${url(nextZip)}"/></item></channel></rss>`
      const payload = Buffer.from(
        JSON.stringify({ version: latest, files: [{ url: url(nextInstaller) }] })
      ).toString('base64')
      const win = JSON.stringify({ payload, signature: 'test' })
      ledger.channels.beta[keyOf] = [checksum(mac), checksum(win)]
      publicIndices.set(origin + indexPaths('beta')[0], mac)
      publicIndices.set(origin + indexPaths('beta')[1], win)
    }
    const keys = new Set([...latestKeys, ...oldKeys])
    const jsonObjects = new Map([['published.json', JSON.stringify(ledger)]])
    const store = {
      async getObject(key, file) {
        if (!jsonObjects.has(key)) return false
        await writeFile(file, jsonObjects.get(key))
        return true
      },
      head(key) {
        return keys.has(key) ? { Metadata: { sha256: sha }, ContentLength: 42 } : null
      },
      listObjects(prefix) {
        return [...keys, ...jsonObjects.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((Key) => ({ Key, Size: 42, LastModified: new Date(now).toISOString() }))
      },
      deleteObject: vi.fn((key) => {
        keys.delete(key)
        jsonObjects.delete(key)
      }),
      async putObject(key, file) {
        jsonObjects.set(key, await readFile(file, 'utf8'))
      }
    }
    const transport = vi.fn(async (url, { method } = {}) => {
      if (method === 'HEAD') {
        const exists = current.has(new URL(url).pathname.slice(1))
        return new Response(null, {
          status: exists ? 200 : 404,
          headers: { 'Content-Length': '42' }
        })
      }
      const source = publicIndices.get(String(url))
      return source ? new Response(source) : new Response(null, { status: 404 })
    })
    const archive = async (version) => {
      if (version === latest) return apiAssets(latestKeys)
      if (version === old) return apiAssets(oldKeys.filter((key) => key !== missingMirror))
      return null
    }
    const report = vi.fn()
    await run({
      options: { work, base, repository, store, transport, archive, report, now },
      store,
      transport,
      latestKeys,
      oldKeys,
      missingMirror,
      jsonObjects,
      keys,
      ledger,
      report
    })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

test('回收核验新版包的双镜像，并按原文件名处理已归档的旧 beta', async () => {
  await cleanupFixture(async ({ options, store, report, oldKeys }) => {
    await cleanup(options)
    expect(store.deleteObject).not.toHaveBeenCalled()
    expect(JSON.parse(report.mock.calls[0][0]).remove.map(({ key }) => key)).toEqual([
      oldKeys[0],
      oldKeys[2]
    ])
    await cleanup({ ...options, apply: true })
    expect(store.deleteObject.mock.calls.flat()).toEqual([oldKeys[0], oldKeys[2]])
  })
})

test('在线索引在执行前变化时，整次回收保留对象', async () => {
  await cleanupFixture(async ({ options, store, transport }) => {
    const pass = transport.getMockImplementation()
    const reads = new Map()
    transport.mockImplementation(async (url, init) => {
      if (String(url).includes('raw.githubusercontent.com') && String(url).includes('/beta/')) {
        const count = (reads.get(String(url)) ?? 0) + 1
        reads.set(String(url), count)
        if (count > 1) return new Response('changed')
      }
      return pass(url, init)
    })
    await expect(cleanup({ ...options, apply: true })).rejects.toThrow('更新索引已变化')
    expect(store.deleteObject).not.toHaveBeenCalled()
  })
})

test('手动作废未发布候选会清除对象并保留其他候选共用的文件', async () => {
  await cleanupFixture(async ({ options, store, jsonObjects, keys }) => {
    const version = '0.1.0-beta.6'
    const solo = archiveKey(version).replace('.zip', '-from-7.delta')
    keys.add(solo)
    const prefix = 'candidates/10-1/'
    const asset = (key) => ({ key, sha256: sha })
    jsonObjects.set(
      prefix + 'candidate.json',
      JSON.stringify({
        version,
        assets: [asset(solo), asset(archiveKey(version))],
        indices: [{}]
      })
    )
    const shared = archiveKey(version)
    const exe = installerKey(version)
    keys.add(shared)
    keys.add(exe)
    const activePrefix = 'candidates/10-2/'
    const indices = []
    for (const mirror of ['cdn', 'github']) {
      for (const path of indexPaths('beta')) {
        const key = activePrefix + mirror + '/' + path
        const source = path.endsWith('.xml')
          ? `<rss><channel><item><sparkle:shortVersionString>${version}</sparkle:shortVersionString><enclosure url="${options.base + shared}"/></item></channel></rss>`
          : JSON.stringify({
              signature: 'mock',
              payload: Buffer.from(
                JSON.stringify({
                  version,
                  files: [{ url: options.base + exe }]
                })
              ).toString('base64')
            })
        jsonObjects.set(key, source)
        indices.push({ mirror, path, key, sha256: checksum(source) })
      }
    }
    jsonObjects.set(
      activePrefix + 'candidate.json',
      JSON.stringify({ version, assets: [asset(shared), asset(exe)], indices })
    )
    await cleanup({ ...options, apply: true, abandon: '10-1' })
    expect(store.deleteObject).toHaveBeenCalledWith(solo)
    expect(store.deleteObject).toHaveBeenCalledWith(prefix + 'candidate.json')
    expect(store.deleteObject).not.toHaveBeenCalledWith(shared)
    expect(store.deleteObject).not.toHaveBeenCalledWith(activePrefix + 'candidate.json')
  })
})

test('冒烟候选独立于正式版本，按编号作废或到期回收，保留同版本其他运行', async () => {
  await cleanupFixture(async ({ options, store, jsonObjects, keys, latestKeys }) => {
    const first = 'candidates/11-1/'
    const second = 'candidates/12-1/'
    for (const prefix of [first, second]) {
      jsonObjects.set(prefix + 'smoke.json', JSON.stringify({ version: '0.1.0-beta.5' }))
      keys.add(prefix + 'assets/test.zip')
    }
    await cleanup({ ...options, abandon: '11-1' })
    expect(store.deleteObject).not.toHaveBeenCalled()
    await cleanup({ ...options, abandon: '11-1', apply: true })
    expect(store.deleteObject.mock.calls.flat()).toEqual([
      first + 'assets/test.zip',
      first + 'smoke.json'
    ])
    expect(keys.has(second + 'assets/test.zip')).toBe(true)

    // 没有正式发布记录时，中断的冒烟上传也按标记时间回收。
    jsonObjects.delete('published.json')
    const list = store.listObjects
    store.listObjects = (prefix) =>
      list(prefix).map((object) => ({
        ...object,
        LastModified: new Date(now - graceMs).toISOString()
      }))
    await cleanup({ ...options, apply: true })
    expect(jsonObjects.has(second + 'smoke.json')).toBe(false)
    expect(keys.has(second + 'assets/test.zip')).toBe(false)
    expect(latestKeys.every((key) => keys.has(key))).toBe(true)
  })
})
