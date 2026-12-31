import { afterEach, expect, test, vi } from 'vitest'
import * as platform from '../../src/renderer/src/host/platform.js'
import { onlineThumbnail } from '../../src/renderer/src/features/home/use-gallery-thumbnail.js'
import { readThumbnail } from '../../src/renderer/src/features/home/background-thumbnail.js'
import { generateKeyPairSync } from 'node:crypto'
import {
  createStageLibrary,
  compactIndex,
  sceneReady,
  resolveScene
} from '../../src/renderer/src/android/stage-library.js'
import { createPhoneHistory, draftPrefix } from '../../src/renderer/src/android/phone-history.js'
import { signIndex, verifyIndex } from '../../scripts/release/android.mjs'

afterEach(() => vi.useRealTimers())
const identity = { serverId: 'computer', fingerprint: 'pin' }
const file = (letter, size = 16) => ({ digest: letter.repeat(64), size })
const scene = { actors: [{ id: 'a', key: 'dress' }], background: 'room' }
const role = {
  id: 'a',
  name: 'A',
  backgrounds: ['room'],
  avatars: [],
  outfits: [
    { key: 'dress', formId: 'f', id: 'd', primary: true, presentation: { model: { id: 'm' } } }
  ]
}

test('舞台保护动作依赖、共享纹理和已固定背景，清理不会丢失完整下载', () => {
  const model = {
    key: 'dress',
    roleId: 'a',
    last: 1,
    manifest: { entry: file('a'), files: { motion: file('b') } }
  }
  const index = {
    limit: 1,
    pins: [],
    scenes: [scene],
    models: [model],
    roles: [role],
    images: [
      { id: 'room', file: file('c') },
      { id: 'other', file: file('d'), last: 9 }
    ]
  }
  expect(compactIndex(index).images.map((i) => i.id)).toEqual(['room'])
  expect(compactIndex(index, true).scenes).toEqual([])
  expect(compactIndex({ ...index, pins: ['a'] }, true).models).toEqual([model])
  expect(sceneReady({ ...index, models: [] }, scene)).toBe(false)
  expect(
    sceneReady(index, {
      actors: [
        { id: 'a', key: 'dress' },
        { id: 'b', key: 'missing' }
      ]
    })
  ).toBe(false)
  expect(resolveScene([role], { actors: [{ id: 'a', formId: 'f' }] }).actors[0].key).toBe('dress')
})

test('空间不足和下载中断都不切换清单，重试复用已有文件，丢失动作后不能标记舞台可用', async () => {
  const files = {}
  let index = {},
    free = 0,
    fail = true
  const transfers = []
  const bridge = async (op, args) => {
    expect(args).toMatchObject(identity)
    if (op === 'stageOpen') return { state: structuredClone(index), files: { ...files }, free }
    if (op === 'stageDownload')
      for (const item of args.files) {
        transfers.push(item.digest[0])
        if (fail && item.digest === file('b').digest) throw Error('中断')
        files[item.digest] = item.size
      }
    if (op === 'stageCommit') index = structuredClone(args.state)
  }
  const store = createStageLibrary(identity, {}, bridge)
  store.attach({
    assets: {
      access: async () => ({
        leaseId: 'token',
        url: 'https://localhost/api/v1/assets/' + 'x'.repeat(32) + '/index.json',
        manifest: { version: 1, entry: file('a'), files: { motion: file('b'), again: file('b') } }
      }),
      releaseAccess: async () => {}
    },
    performance: { getLocalStageMotions: async () => ({}) },
    conversations: {
      getOfflineCatalog: async () => ({ version: 1, roles: [structuredClone(role)] })
    }
  })
  await store.select({ actors: [{ id: 'a', formId: 'f' }] })
  expect(store.getSnapshot().problem).toContain('空间不足')
  expect(transfers).toEqual([])
  free = 1e9
  await store.retry()
  expect(index).toEqual({})
  fail = false
  await store.retry()
  expect(transfers).toEqual(['a', 'b', 'b'])
  expect(index.scenes).toHaveLength(1)
  expect(JSON.stringify(index)).not.toContain('https://')
  delete files[file('b').digest]
  expect((await store.open()).scenes).toEqual([])
  expect(store.getSnapshot().missing).toBe(1)
})

function historyFixture() {
  const map = new Map()
  const storage = {
    getItem: (key) => map.get(key),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k)
  }
  const chats = [{ id: '1', title: '旧会话', rows: [], revision: 1 }]
  const ledger = createPhoneHistory(identity, storage, async (op) =>
    op === 'historyRead' ? { version: 1, chats } : true
  )
  const client = {
    getOfflineIndex: async () => ({ complete: false, chats: [] }),
    getSubmissionReceipt: vi.fn()
  }
  const owner = {
    inputs: new Map(),
    subscribe: () => () => {},
    getSnapshot: () => ({ target: { chatId: '1' } })
  }
  const observe = () =>
    ledger.observe(
      owner,
      {
        conversations: client,
        observeConnection: (listener) => {
          listener({ connected: true })
          return () => {}
        }
      },
      () => {}
    )
  return { map, ledger, client, observe }
}
test('收到部分列表保留记录，完整列表确认删除后转存未发送草稿', async () => {
  vi.useFakeTimers()
  const { map, ledger, client, observe } = historyFixture()
  await ledger.open()
  map.set(draftPrefix + 'chat:1', '待发送')
  const stop = observe()
  await vi.advanceTimersByTimeAsync(300)
  expect(ledger.current().chats.length).toBe(1)
  expect(ledger.current().saved).toEqual([])
  client.getOfflineIndex = async () => ({ complete: true, chats: [] })
  await ledger.retry()
  expect(ledger.current().chats).toEqual([])
  expect(ledger.current().saved[0].text).toBe('待发送')
  stop()
})
test('先记业务身份，未受理原样重试复用旧号，收到回执不能覆盖新草稿', async () => {
  const { map, ledger, client, observe } = historyFixture()
  const stop = observe()
  const key = 'chat:1'
  ledger.begin(key, '1', { text: '原文' }, '原文', { requestId: 'first' })
  expect(() => ledger.begin(key, '1', { text: '原文' }, '原文', {})).toThrow('尚未确认是否发出')
  await ledger.check()
  expect(client.getSubmissionReceipt).not.toHaveBeenCalled()
  ledger.settle('first')
  client.getSubmissionReceipt.mockResolvedValueOnce({ status: 'absent' })
  await ledger.check()
  const retry = { requestId: 'other' }
  ledger.begin(key, '1', { text: '原文' }, '原文', retry)
  expect(retry.requestId).toBe('first')
  ledger.settle('first')
  ledger.edited(key, '新内容')
  map.set(draftPrefix + key, '新内容')
  client.getSubmissionReceipt.mockResolvedValueOnce({ status: 'accepted' })
  await ledger.check()
  expect(ledger.current().pending).toEqual([])
  expect(map.get(draftPrefix + key)).toBe('新内容')
  stop()
})

test('索引签名覆盖包标识、渠道和版本，测试版不能用于稳定渠道', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const data = {
    schema: 1,
    package: 'org.dsakiko.android',
    channel: 'beta',
    versionName: '0.2.0-beta.1',
    versionCode: 2,
    size: 123,
    sha256: 'a'.repeat(64),
    commit: 'b'.repeat(40)
  }
  const envelope = signIndex(data, privateKey)
  expect(verifyIndex(envelope, 'beta', publicKey)).toEqual(data)
  expect(() => verifyIndex(envelope, 'stable', publicKey)).toThrow()
  expect(() => verifyIndex({ ...envelope, payload: 'dGVzdA==' }, 'beta', publicKey)).toThrow()
  expect(() =>
    verifyIndex(signIndex({ ...data, channel: 'stable' }, privateKey), 'stable', publicKey)
  ).toThrow()
})

test('只同步最近十个会话的正文，回溯后锚点退回最近仍存在的行', async () => {
  const { map, ledger, client, observe } = historyFixture()
  await ledger.open()
  const chats = Array.from({ length: 14 }, (_, i) => ({
    id: String(i + 1),
    title: '会话' + i,
    revision: 2
  }))
  client.getOfflineIndex = async () => ({ complete: true, chats })
  client.getOfflineHistory = vi.fn(async (id) => ({
    id,
    rows: [{ id: 'first' }, { id: 'last' }],
    hash: 'a'
  }))
  const stop = observe()
  await ledger.retry()
  expect(ledger.current().chats).toHaveLength(14)
  expect(client.getOfflineHistory).toHaveBeenCalledTimes(10)
  map.set('reading.1', JSON.stringify({ chatId: '1', id: 'last' }))
  map.set(draftPrefix + 'chat:1', '新的草稿')
  chats[0].revision++
  client.getOfflineHistory.mockResolvedValueOnce({ id: '1', rows: [{ id: 'first' }], hash: 'b' })
  await ledger.retry()
  expect(JSON.parse(map.get('reading.1')).id).toBe('first')
  expect(map.get(draftPrefix + 'chat:1')).toBe('新的草稿')
  expect(ledger.current().notice).toContain('历史已变化')
  stop()
})
test('核对期间离开页面，迟到的受理结果不会修改原草稿', async () => {
  const { map, ledger, client, observe } = historyFixture()
  const stop = observe()
  const key = 'chat:1'
  map.set(draftPrefix + key, '原文')
  ledger.begin(key, '1', { text: '原文' }, '原文', { requestId: 'id' })
  ledger.settle('id')
  const pending = Promise.withResolvers()
  client.getSubmissionReceipt.mockReturnValue(pending.promise)
  const check = ledger.check()
  await Promise.resolve()
  stop()
  pending.resolve({ status: 'accepted' })
  await check
  expect(map.get(draftPrefix + key)).toBe('原文')
  expect(ledger.current().pending).toHaveLength(1)
})

test('联网发送前落盘的摘要和电脑实际受理材料一致', async () => {
  const { fingerprint } = await import('../../src/backend/core/support.js')
  const { ledger } = historyFixture()
  const options = { requestId: 'receipt' }
  const submission = { text: '测试', attachments: [] }
  await ledger.record('chat:1', '1', { text: '测试' }, '测试', options, submission)
  const input = {
    kind: 'user',
    content: submission,
    extensions: {},
    source: { kind: 'manual' },
    id: null
  }
  expect(ledger.current().pending[0].proof).toBe(fingerprint({ input, options, replaceId: null }))
})

test('完整离线向前分页时校验历史指纹，版本变化保留上次完整副本', async () => {
  vi.useFakeTimers()
  const { ledger, client, observe } = historyFixture()
  await ledger.open()
  client.getOfflineIndex = async () => ({ complete: true, chats: [{ id: '1', revision: 2 }] })
  let changed = false
  client.getOfflineHistory = vi.fn(async (id, { before }) => ({
    id,
    hash: changed && before ? 'changed' : 'first',
    revision: 2,
    truncated: !before,
    before: before ? null : 'last',
    rows: [{ id: before ? 'first' : 'last' }],
    replays: [{ turnId: before ? 'one' : 'two' }]
  }))
  const stop = observe()
  await ledger.pin('1', 'voice')
  const saved = ledger.current()
  expect(saved.chats[0].rows.map((row) => row.id)).toEqual(['first', 'last'])
  expect(saved.chats[0].replays.map((row) => row.turnId)).toEqual(['one', 'two'])
  expect(saved.pins['1']).toBe('voice')
  changed = true
  await ledger.retry()
  expect(ledger.current().error).toContain('会话有更新')
  expect(ledger.current().chats).toEqual(saved.chats)
  stop()
})

test('旧电脑暂停历史与回执，不会放过未确认的发送，仍允许其他会话正常在线发送', async () => {
  vi.useFakeTimers()
  const { ledger, client, observe } = historyFixture()
  await ledger.open()
  const stop = observe()
  ledger.begin('a', '1', { text: '消息' }, '消息', { requestId: 'abc' })
  ledger.settle('abc')
  ledger.setLegacy(true)
  await ledger.retry()
  await ledger.check()
  expect(client.getSubmissionReceipt).not.toHaveBeenCalled()
  await expect(ledger.record('a', '1', {}, '', {})).rejects.toThrow('上次发送尚未核对')
  await ledger.record('b', '2', {}, '', {})
  expect(ledger.current().pending).toHaveLength(1)
  client.getSubmissionReceipt.mockResolvedValue({ status: 'removed' })
  ledger.setLegacy(false)
  await ledger.check()
  expect(ledger.current().pending).toHaveLength(0)
  stop()
})

async function downloadFixture(batch = false) {
  vi.useFakeTimers()
  const { ledger, client, observe } = historyFixture()
  const files = {}
  let saved = {},
    free = 1e8
  const commits = [],
    transfers = []
  const library = createStageLibrary(identity, {}, async (op, input) => {
    if (op === 'stageOpen') return { state: structuredClone(saved), files: { ...files }, free }
    if (op === 'stageDownload')
      for (const item of input.files) {
        transfers.push(item.digest[0])
        files[item.digest] = item.size
      }
    if (op === 'stageCommit') {
      commits.push(input)
      saved = input.state
    }
  })
  const copy = {
    hash: 'fixed',
    id: '1',
    revision: 3,
    rows: [
      { id: 'r1', audio: 'sound', files: [{ id: 'image', type: 'image/png' }] },
      { id: 'r2', audio: 'other' }
    ],
    replays: [],
    truncated: false
  }
  if (batch)
    copy.downloadInfo = {
      objects: {
        'file:image': [file('a').digest],
        'file:sound': [file('b').digest],
        'file:other': [file('b').digest]
      },
      sizes: { [file('a').digest]: 16, [file('b').digest]: 16 }
    }
  client.getOfflineHistory = vi.fn(async () => structuredClone(copy))
  const assets = {
    access: vi.fn(async ({ id }) => ({
      leaseId: id,
      file: file(id === 'image' ? 'a' : 'b'),
      url: 'https://example.test/' + id
    })),
    releaseAccess: vi.fn(async () => {})
  }
  library.history = ledger
  library.attach({ assets })
  await ledger.open()
  const stop = observe()
  const controls = library.downloads
  const current = () => library.getSnapshot().download
  await controls.estimate('1', 'voice', batch)
  return {
    controls,
    current,
    ledger,
    commits,
    transfers,
    stop,
    library,
    assets,
    copy,
    space: (n) => {
      free = n
    }
  }
}
test('会话下载去重并等候确认，确认后才一次提交历史与全部媒体引用', async () => {
  const { controls, current, ledger, commits, transfers, stop, assets } = await downloadFixture()
  expect(current().phase).toBe('confirm')
  expect(current().size - current().historyBytes).toBe(32)
  expect(commits).toHaveLength(0)
  expect(transfers).toEqual([])
  expect(assets.releaseAccess).toHaveBeenCalledTimes(3)
  await controls.start()
  expect(transfers).toEqual(['b', 'a'])
  expect(commits).toHaveLength(1)
  expect(commits[0].projection.pins['1']).toBe('voice')
  expect(commits[0].state.historyFiles).toHaveLength(3)
  expect(ledger.current().pins['1']).toBe('voice')
  expect(current()).toBeNull()
  stop()
})
test('暂停后可继续或取消，已确认前的取消不改变保留范围', async () => {
  const { controls, current, ledger, commits, transfers, stop } = await downloadFixture()
  const work = controls.start()
  controls.pause()
  await vi.advanceTimersByTimeAsync(1)
  expect(current().paused).toBe(true)
  expect(transfers).toEqual([])
  controls.cancel()
  await work
  expect(ledger.current().pins).toBeUndefined()
  expect(commits).toHaveLength(0)
  await controls.estimate('1', 'text')
  const retry = controls.start()
  controls.pause()
  await vi.advanceTimersByTimeAsync(1)
  controls.pause()
  await retry
  expect(transfers).toEqual(['a'])
  expect(ledger.current().pins['1']).toBe('text')
  stop()
})
test('确认后空间不足或历史变化不替换旧副本，下载中断可重试', async () => {
  const { controls, ledger, current, space, copy, commits, stop } = await downloadFixture()
  space(0)
  await controls.start()
  expect(current().error).toContain('空间不足')
  space(1e8)
  await controls.estimate('1', 'voice')
  copy.hash = 'changed'
  await controls.start()
  expect(current().error).toContain('会话有更新')
  expect(commits).toHaveLength(0)
  expect(ledger.current().chats[0].rows).toEqual([])
  await controls.estimate('1', 'voice')
  controls.interrupt()
  expect(current().error).toContain('连接已变化')
  await controls.estimate('1', 'voice')
  await controls.start()
  expect(ledger.current().pins['1']).toBe('voice')
  stop()
})

test('换装只刷新演出并补回原文译文，从完整切回标准时重新读取近期范围', async () => {
  const { ledger, client, observe } = historyFixture()
  await ledger.open()
  const item = { id: '1', title: '对话', revision: 2, replayVersion: 'spring' }
  client.getOfflineIndex = async () => ({ complete: true, chats: [item] })
  client.getOfflineHistory = vi.fn(async (id, options) => {
    const turnId = options.before ? 'old' : 'latest'
    const line = { text: '早上好', translation: 'おはよう' }
    const same = options.rowsVersion === 'same'
    const guide = { lineRef: { lineId: 'l' }, ...(same ? {} : line) }
    return {
      ...item,
      id,
      hash: 'text',
      rowsVersion: 'same',
      ...(same ? {} : { rows: [{ id: 'l', turnId, ...line }] }),
      before: options.before ? null : 'latest',
      truncated: !options.before,
      replays: [{ turnId, outfit: item.replayVersion, guides: [guide] }]
    }
  })
  const stop = observe()
  try {
    await ledger.pin('1', 'text')
    expect(ledger.current().chats[0].rows).toHaveLength(2)
    item.replayVersion = 'summer'
    await ledger.retry()
    expect(client.getOfflineHistory.mock.lastCall[1].rowsVersion).toBe('same')
    expect(ledger.current().chats[0].replays[0]).toMatchObject({
      outfit: 'summer',
      guides: [{ text: '早上好', translation: 'おはよう' }]
    })
    await ledger.pin('1', null)
    await ledger.retry()
    expect(client.getOfflineHistory.mock.lastCall[1].rowsVersion).toBeUndefined()
    expect(ledger.current().chats[0].rows).toHaveLength(1)
  } finally {
    stop()
  }
})

test('手机用同一批清单切换语音范围，共享文件只计一次，计算阶段不申请票据', async () => {
  const { controls, current, assets, transfers, commits, stop } = await downloadFixture(true)
  expect(current()).toMatchObject({ phase: 'confirm', textSize: 16, voiceSize: 32 })
  controls.select('text')
  expect(current().size - current().historyBytes).toBe(16)
  controls.select('voice')
  expect(current().size - current().historyBytes).toBe(32)
  expect(assets.access).not.toHaveBeenCalled()
  controls.select('text')
  await controls.start()
  expect(transfers).toEqual(['a'])
  expect(commits[0].projection.chats[0]).not.toHaveProperty('downloadInfo')
  stop()
})

test('手机图库重挂载命中小图时不重复读取原图或申请租约', async () => {
  const local = new Map()
  const { cache } = createStageLibrary(
    identity,
    {
      async read(file, load, signal) {
        if (!local.has(file.digest)) local.set(file.digest, await load(signal))
        return local.get(file.digest)
      }
    },
    async () => {}
  )
  const assets = {
    access: vi.fn(async () => ({ leaseId: 'first', url: 'data:image/png;base64,AQID' })),
    releaseAccess: vi.fn(async () => {})
  }
  vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 100, close() {} }))
  try {
    for (let n = 0; n < 4; n++) {
      const blob = await readThumbnail({ assets }, cache, 'sample', new AbortController().signal)
      expect(blob.size).toBe(3)
    }
    expect(assets.access).toHaveBeenCalledTimes(1)
    expect(assets.releaseAccess).toHaveBeenCalledTimes(1)
    expect(assets.releaseAccess).toHaveBeenCalledWith('first')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('在线服装小图在手机上复用，切换电脑或更换版本重新读取，旧目录不写入无版本的缓存', async () => {
  function phoneCache(serverId) {
    const files = new Map()
    return createStageLibrary(
      { ...identity, serverId },
      {
        async read(file, load, signal) {
          if (!files.has(file.digest)) files.set(file.digest, await load(signal))
          return files.get(file.digest)
        },
        async remove(digest) {
          files.delete(digest)
        }
      },
      async () => {}
    ).cache
  }
  const host = { resourceCache: phoneCache('first') }
  const current = vi.spyOn(platform, 'optionalPlatform').mockReturnValue(host)
  const download = vi.fn(async () => 'data:image/webp;base64,AQID')
  async function open(key) {
    const picture = await onlineThumbnail(key, download)
    try {
      const data = await fetch(picture.url)
      expect(data.headers.get('content-type')).toBe('image/webp')
    } finally {
      picture.release?.()
    }
  }
  try {
    await open('outfit:first')
    await open('outfit:first')
    expect(download).toHaveBeenCalledTimes(1)
    await open('outfit:changed')
    host.resourceCache = phoneCache('second')
    await open('outfit:first')
    expect(download).toHaveBeenCalledTimes(3)
    await open(null)
    await open(null)
    expect(download).toHaveBeenCalledTimes(5)
  } finally {
    current.mockRestore()
  }
})
