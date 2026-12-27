import { afterEach, test, expect, vi } from 'vitest'
import { createPhoneHistory } from '../../src/renderer/src/android/phone-history.js'
import { createStageLibrary } from '../../src/renderer/src/android/stage-library.js'
import {
  connectionNotice,
  eventProbe,
  requestProbe
} from '../../src/renderer/src/android/connectivity.js'
import { homeCopy, installHomeCopy, localReplay } from '../../src/renderer/src/android/home-copy.js'
import { Performance as Planner } from '../../src/backend/performance/interface.js'
import { Performance as Playback } from '../../src/renderer/src/performance/interface.js'
import { Conversations } from '../../src/backend/conversation/interface.js'
import { HomeFlow } from '../../src/renderer/src/features/home/home-flow.js'

vi.mock('pixi.js', () => ({ Application: class {}, RenderTexture: {}, Ticker: {} }))
const { StageActor } = await import('../../src/renderer/src/features/home/stage-actor.js')
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const identity = { serverId: 'pc', fingerprint: 'pin' }
const file = (n) => ({ digest: n.repeat(64), size: 32 })
const view = { chat: { id: 'one' }, history: { hash: 'v1' }, admission: { canGenerate: true } }
const manifest = { version: 1, entry: file('a'), files: { texture: file('b') } }
const presentation = { model: { id: 'model' } }
const outfit = {
  id: 'dress',
  formId: 'form',
  primary: true,
  presentation,
  roleId: 'a',
  key: JSON.stringify(['a', 'form', 'dress', 'model', null])
}
const role = { id: 'a', defaultFormId: 'form', outfits: [outfit], avatars: [], backgrounds: [] }
const directory = {
  revision: '1',
  scenes: [{ chatId: 'one', actors: [{ id: 'a', formId: 'form' }] }]
}
const stage = { slots: [{ id: 'a', presentation }] }
const copy = {
  id: 'one',
  mode: 'single-character',
  stage,
  rows: [],
  characterIds: ['a'],
  hash: 'v1'
}
function libraryFixture() {
  let state = {
    version: 1,
    roles: [role],
    scenes: [],
    pins: ['a'],
    limit: 1e9,
    directory,
    models: [{ ...outfit, manifest }],
    images: [{ id: 'other', file: file('c') }]
  }
  const files = Object.fromEntries(['a', 'b', 'c'].map((n) => [file(n).digest, 32]))
  const verified = [],
    downloaded = []
  const calls = vi.fn(async (op, input) => {
    expect(input).toMatchObject(identity)
    if (op === 'stageOpen')
      return {
        state: structuredClone(state),
        files: { ...files },
        base: 'local/',
        free: 1e9,
        onDemand: true
      }
    if (op === 'stageVerify') {
      verified.push(...Object.keys(input.files))
      return Object.fromEntries(Object.entries(input.files).filter(([key, n]) => files[key] === n))
    }
    if (op === 'stageCommit') state = structuredClone(input.state)
    if (op === 'stageDownload')
      for (const f of input.files) {
        downloaded.push(f.digest)
        files[f.digest] = f.size
      }
  })
  const store = createStageLibrary(identity, {}, calls)
  const access = vi.fn(async () => ({
    url: 'https://server/api/v1/assets/' + 'a'.repeat(32) + '/index.json',
    manifest,
    leaseId: 'remote'
  }))
  const release = vi.fn(async () => {})
  const client = {
    assets: { access, releaseAccess: release },
    performance: { getLocalStageMotions: vi.fn(async () => ({})) },
    conversations: {
      getOfflineCatalog: vi.fn(async () => ({ version: 2, revision: '1', unchanged: true }))
    }
  }
  store.attach(client, { offline: false })
  store.setCapabilities(new Set(['stage-directory']))
  return { client, store, access, release, calls, verified, downloaded, files, state: () => state }
}
test('打开目录不验无关文件，共享一个本机引用，完整命中零租约', async () => {
  const { client, store, access, release, calls, verified, downloaded } = libraryFixture()
  await store.open()
  expect(verified).toEqual([])
  const get = () => client.assets.access(presentation.model, null, null, { modelManifest: true })
  const [first, second] = await Promise.all([get(), get()])
  expect(first.url).toBe('local/' + file('a').digest)
  expect(first.leaseId).not.toBe(second.leaseId)
  expect(verified).toHaveLength(2)
  await store.select(directory.scenes[0])
  expect(store.getSnapshot().problem).toBe('')
  expect(client.conversations.getOfflineCatalog).toHaveBeenCalledWith({
    directory: true,
    known: '1'
  })
  expect(access).not.toHaveBeenCalled()
  expect(verified).not.toContain(file('c').digest)
  expect(downloaded).toEqual([])
  await client.assets.releaseAccess(first.leaseId)
  expect(calls.mock.calls.filter(([op]) => op === 'stageRelease')).toHaveLength(0)
  await client.assets.releaseAccess(second.leaseId)
  await client.assets.releaseAccess(second.leaseId)
  expect(calls.mock.calls.filter(([op]) => op === 'stageRelease')).toHaveLength(1)
  expect(release).not.toHaveBeenCalled()
})
test('缺一张纹理只补缺项，目录半包不覆盖原选择', async () => {
  const { client, store, files, state, downloaded, release } = libraryFixture()
  delete files[file('b').digest]
  await store.select(directory.scenes[0])
  expect(downloaded).toEqual([file('b').digest])
  expect(release).toHaveBeenCalledTimes(1)
  client.conversations.getOfflineCatalog.mockResolvedValue({
    version: 2,
    revision: 'other',
    roles: [],
    scenes: []
  })
  await store.select(directory.scenes[0])
  expect(store.getSnapshot().problem).toContain('不完整')
  expect(state().directory).toEqual(directory)
})
test.each([1, 10, 100])('%i 个会话通过一个完整索引按版本同步目录', async (count) => {
  const store = {
    list: vi.fn(async () =>
      Array.from({ length: count }, (_, i) => ({
        id: String(i),
        stageActors: [],
        stageBackground: null
      }))
    )
  }
  const ctx = {
    store,
    characters: { list: async () => [], state: async () => ({ characters: {} }) }
  }
  const catalog = Conversations.prototype.getOfflineCatalog.bind(ctx)
  const result = await catalog({ directory: true })
  expect(result.scenes).toHaveLength(count)
  expect(await catalog({ directory: true, known: result.revision })).toEqual({
    version: 2,
    revision: result.revision,
    unchanged: true
  })
  expect(store.list).toHaveBeenCalledTimes(2)
})
test('已删除的剧场服装回退到会话当前服装，无正式选择不采用另一会话的服装', () => {
  const old = { model: { id: 'old' } }
  const index = {
    roles: [role],
    directory,
    images: [],
    models: [outfit, { roleId: 'a', presentation: old }]
  }
  const chat = {
    ...copy,
    mode: 'scripted-dialogue',
    replays: [
      {
        turnId: 't',
        scene: { slots: [{ id: 'a', presentation: old }] },
        guides: [{ text: 'test' }]
      }
    ]
  }
  expect(
    localReplay(index, chat, { kind: 'turn', turnId: 't' }).scene.slots[0].presentation
  ).toEqual(presentation)
  expect(homeCopy(index, { ...copy, active: true }).history.hash).toBeUndefined()
})
test('正式快照先到不回灌本地裁剪副本，本地投影不恢复历史编辑', () => {
  const client = {
    characters: {},
    performance: {},
    onboarding: {},
    setup: {},
    settings: {},
    assets: {},
    conversations: {
      observe: (_, fn) => {
        fn(view)
        return () => {}
      }
    }
  }
  installHomeCopy(
    client,
    {
      getSnapshot: () => ({ index: { roles: [], models: [], images: [] } }),
      history: { current: () => ({ chats: [copy] }) }
    },
    { offline: false }
  )
  const sink = vi.fn()
  client.conversations.observe('one', sink)
  expect(sink).toHaveBeenCalledTimes(1)
  const flow = {
    state: { target: { chatId: 'one' }, snapshot: view },
    recoverMissingEdits: vi.fn()
  }
  HomeFlow.prototype.acceptSnapshot.call(flow, { ...view, local: true }, true)
  expect(flow.recoverMissingEdits).not.toHaveBeenCalled()
})
function messages() {
  const map = new Map()
  const storage = {
    getItem: (key) => map.get(key),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key)
  }
  let report
  const initial = () => createPhoneHistory(identity, storage, async () => ({}))
  const ledger = initial()
  const client = {
    getSnapshot: vi.fn(async () => view),
    createTurn: vi.fn(async () => {}),
    getSubmissionReceipt: vi.fn(async () => ({ status: 'unknown' }))
  }
  const flow = {
    inputs: new Map(),
    subscribe: () => () => {},
    getSnapshot: () => ({ loading: true, snapshot: view })
  }
  function connect(instance = ledger) {
    instance.setCapabilities(new Set(['conditional-text', 'submission-receipt']))
    const stop = instance.observe(
      flow,
      {
        conversations: client,
        observeConnection: (fn) => {
          report = fn
          return () => {}
        }
      },
      () => {}
    )
    report({ connected: false })
    return stop
  }
  return { ledger, client, initial, connect, report: (value) => report({ connected: value }), map }
}
test('同一会话一条挂起，重连只提交一次，保留后写的草稿', async () => {
  const { ledger, client, connect, report, map } = messages()
  const stop = connect()
  expect(ledger.queueText('one', '你好', '你好', 'v1')).toBe(true)
  expect(() => ledger.queueText('one', '第二条', '第二条', 'v1')).toThrow()
  expect(ledger.queueText('other', '另一条', '另一条', 'v1')).toBe(true)
  ledger.cancel(ledger.current().pending[1].requestId)
  map.set('dsakiko.home.draft.v1.chat:one', '下一条')
  report(true)
  report(true)
  await ledger.check()
  expect(client.createTurn).toHaveBeenCalledExactlyOnceWith(
    'one',
    { text: '你好', attachments: [] },
    expect.any(Object),
    'v1'
  )
  expect(map.get('dsakiko.home.draft.v1.chat:one')).toBe('下一条')
  expect(ledger.current().pending).toEqual([])
  stop()
})
test('原条件冲突、重启、取消都不能自动补发', async () => {
  const { ledger, initial, client, connect, report } = messages()
  const stop = connect()
  ledger.queueText('one', 'x', 'x', 'v0')
  report(true)
  await ledger.check()
  expect(ledger.current().pending[0].status).toBe('conflict')
  expect(client.createTurn).not.toHaveBeenCalled()
  await ledger.resend(ledger.current().pending[0].requestId)
  expect(client.createTurn).toHaveBeenCalledTimes(1)
  report(false)
  ledger.queueText('one', 'y', 'y', 'v1')
  stop()
  const next = initial()
  await next.open()
  const close = connect(next)
  report(true)
  await next.check()
  expect(next.current().pending[0].status).toBe('paused')
  expect(client.createTurn).toHaveBeenCalledTimes(1)
  close()
})
test('写入丢回执只查原编号，已移除不复活', async () => {
  const { ledger, client, connect, report } = messages()
  const stop = connect()
  client.createTurn.mockRejectedValue(Error('断流'))
  ledger.queueText('one', 'x', 'x', 'v1')
  const id = ledger.current().pending[0].requestId
  report(true)
  await ledger.check()
  expect(client.getSubmissionReceipt).toHaveBeenCalledWith(
    'one',
    id,
    expect.stringMatching(/^[a-f0-9]{64}$/)
  )
  expect(ledger.current().pending[0].status).toBe('unknown')
  report(false)
  report(true)
  client.getSubmissionReceipt.mockResolvedValue({ status: 'removed' })
  await ledger.check()
  expect(ledger.current().pending).toEqual([])
  expect(client.createTurn).toHaveBeenCalledTimes(1)
  stop()
})
test('中断跨重试保留 500ms 和 10s 边界，恢复撤销延迟提示', () => {
  vi.useFakeTimers()
  const show = vi.fn(),
    notice = connectionNotice(show)
  notice.change({ connected: false })
  vi.advanceTimersByTime(300)
  expect(show).not.toHaveBeenCalled()
  notice.change({ connected: false })
  vi.advanceTimersByTime(200)
  expect(show).toHaveBeenLastCalledWith('正在重新连接')
  vi.advanceTimersByTime(9500)
  expect(show).toHaveBeenLastCalledWith('离线')
  notice.change({ connected: true })
  expect(show).toHaveBeenLastCalledWith('')
  notice.change({ connected: false })
  vi.advanceTimersByTime(300)
  notice.change({ connected: true })
  vi.advanceTimersByTime(20000)
  expect(show).toHaveBeenLastCalledWith('')
})
test('心跳暂停、合并和过时应答，HTTP 检查结果不污染新通信', async () => {
  vi.useFakeTimers()
  const send = vi.fn(),
    fail = vi.fn(),
    probe = eventProbe(send, fail)
  probe.start()
  vi.advanceTimersByTime(15000)
  probe.check()
  expect(send).toHaveBeenCalledTimes(1)
  probe.pause()
  vi.advanceTimersByTime(60000)
  expect(fail).not.toHaveBeenCalled()
  probe.start(true)
  probe.received('probe-1')
  vi.advanceTimersByTime(4000)
  expect(fail).toHaveBeenCalledTimes(1)
  const check = vi.fn(async () => {
    throw Error('中断')
  })
  const http = requestProbe(check, fail)
  http.error()
  http.error()
  http.error()
  await Promise.resolve()
  http.success()
  await vi.advanceTimersByTimeAsync(0)
  expect(check).toHaveBeenCalledTimes(1)
  expect(fail).toHaveBeenCalledTimes(1)
})
test('连续切换的旧画面在第一次选择后 1 秒隐藏，回到原模型可恢复', async () => {
  vi.useFakeTimers()
  const actor = new StageActor({}, vi.fn(), {})
  actor.state.shownOutfitKey = JSON.stringify(['model', null, null])
  actor.surface = { model: { visible: true }, destroy: vi.fn() }
  actor.reset()
  vi.advanceTimersByTime(600)
  actor.reset()
  vi.advanceTimersByTime(399)
  expect(actor.surface.model.visible).toBe(true)
  vi.advanceTimersByTime(1)
  expect(actor.surface.model.visible).toBe(false)
  expect(actor.state.waitingFrame).toBe(true)
  await actor.showModel(presentation)
  expect(actor.surface.model.visible).toBe(true)
  actor.dispose()
})
const line = (i) => ({
  slotId: 'a',
  lineRef: { turnId: 'turn', lineId: String(i) },
  text: String(i),
  audio: null,
  ready: true,
  performance: { motion: 'auto', expression: 'auto' }
})
test('演出窗口只下发连续就绪且已揭晓的同轮材料，正式播放复用排定的动作', async () => {
  vi.useFakeTimers()
  const planner = new Planner({ now: () => Date.now() })
  const id = await planner.createSequence(
    {
      background: null,
      slots: [
        {
          id: 'a',
          displayName: 'A',
          presentation: null,
          layout: { x: 0.5, y: 0.5, scale: 1, facing: 'right' }
        }
      ]
    },
    { timedDialogue: true }
  )
  const ids = await planner.appendGuides(id, [
    line(1),
    line(2),
    { ...line(3), revealAt: Date.now() + 60000 },
    line(4)
  ])
  const sink = vi.fn()
  const stop = planner.observe(id, sink, true)
  const { upcoming, current } = sink.mock.lastCall[0].snapshot
  expect(upcoming.map((g) => g.guideId)).toEqual([ids[1]])
  await vi.advanceTimersByTimeAsync(current.durationMs)
  expect((await planner.getProgress(id)).current.guide).toEqual(upcoming[0].guide)
  stop()
})
test.each([3, 5, 8])('第三句断网，有连续材料时播到第 %i 句，重连不重播', async (end) => {
  vi.useFakeTimers()
  let push
  const output = { play: vi.fn(), stop: vi.fn() }
  const player = new Playback({
    client: {
      performance: {
        observe: (_, fn) => {
          push = fn
          return () => {}
        }
      }
    },
    output,
    now: () => Date.now()
  })
  player.offlineStore = {
    prefetch: vi.fn(),
    available: async (asset) => asset.id !== String(end + 1)
  }
  const part = (i) => ({
    guideId: String(i),
    durationMs: 100,
    guide: { ...line(i), audio: { asset: { id: String(i) }, durationMs: 100 } },
    elapsedMs: 0,
    startMs: (i - 3) * 100
  })
  const progress = { scene: stage, current: part(3), upcoming: [4, 5, 6, 7, 8].map(part) }
  player.follow('seq')
  push(progress)
  player.disconnected = true
  player.scheduleContinuation()
  await vi.advanceTimersByTimeAsync(550)
  expect(output.play.mock.calls.map(([g]) => g.text)).toEqual(
    Array.from({ length: end - 2 }, (_, i) => String(i + 3))
  )
  player.disconnected = false
  push({ ...progress, current: part(end), upcoming: [] })
  expect(output.play).toHaveBeenCalledTimes(end - 2)
  player.close()
})

test('前台和后台共用远端票据，补齐后新实例本机读取，旧实例卸载才归还', async () => {
  const { client, store, files, release, access } = libraryFixture()
  delete files[file('b').digest]
  await store.open()
  const get = () => client.assets.access(presentation.model, null, null, { modelManifest: true })
  const first = await get()
  expect(first.url).toContain('https:')
  await store.select(directory.scenes[0])
  expect(access).toHaveBeenCalledTimes(1)
  expect(release).not.toHaveBeenCalled()
  const second = await get()
  expect(second.url).toContain('local/')
  await client.assets.releaseAccess(first.leaseId)
  expect(release).toHaveBeenCalledTimes(1)
  await client.assets.releaseAccess(second.leaseId)
  expect(release).toHaveBeenCalledTimes(1)
})

test.each([10, 100, 300, 800])(
  '正式订阅延迟 %i ms 时，本机投影与模型先返回，会话写入等正式基线',
  async (rtt) => {
    vi.useFakeTimers()
    const { store, client, access, downloaded } = libraryFixture()
    await store.open()
    store.history = { current: () => ({ chats: [copy] }) }
    const write = vi.fn(async () => true)
    Object.assign(client.conversations, {
      observe: (_, listener) => {
        const timer = setTimeout(() => listener(view), rtt)
        return () => clearTimeout(timer)
      },
      setPresentation: write
    })
    Object.assign(client, { onboarding: {}, setup: {}, settings: {}, characters: {} })
    installHomeCopy(client, store, { offline: false })
    const sink = vi.fn()
    const stop = client.conversations.observe('one', sink)
    expect(sink.mock.calls[0][0].local).toBe(true)
    const lease = await client.assets.access(presentation.model, null, null, {
      modelManifest: true
    })
    expect(lease.local).toBe(true)
    expect(access).not.toHaveBeenCalled()
    expect(downloaded).toEqual([])
    await vi.advanceTimersByTimeAsync(rtt - 1)
    await expect(client.conversations.setPresentation('one', {})).rejects.toThrow('同步')
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(sink.mock.calls[1][0]).toBe(view)
    await client.conversations.setPresentation('one', {})
    expect(write).toHaveBeenCalledTimes(1)
    await client.assets.releaseAccess(lease.leaseId)
    stop()
  }
)

test('目录队列堵塞时，语音预取可提前完成并被续播读取，随后合并提交', async () => {
  const { store, client, access, downloaded, state } = libraryFixture()
  await store.open()
  store.history = { observe: () => () => {} }
  client.observeConnection = (listener) => {
    listener({ connected: true })
    return () => {}
  }
  const stop = store.observe({ subscribe: () => () => {}, getSnapshot: () => ({ loading: true }) })
  const wait = Promise.withResolvers()
  client.conversations.getOfflineCatalog.mockReturnValue(wait.promise)
  const selecting = store.select(directory.scenes[0])
  await vi.waitFor(() => expect(client.conversations.getOfflineCatalog).toHaveBeenCalled())
  access.mockResolvedValue({ url: 'https://server/voice', file: file('d'), leaseId: 'voice' })
  const item = { id: 'audio', voice: true }
  const prefetch = store.prefetch([item])
  await store.prefetch([item])
  await vi.waitFor(async () => expect(await store.available(item)).toBe(true))
  expect(downloaded).toEqual([file('d').digest])
  expect(state().images.some((i) => i.id === item.id)).toBe(false)
  wait.resolve({ version: 2, revision: '1', unchanged: true })
  await Promise.all([selecting, prefetch])
  expect(state().images.some((i) => i.id === item.id)).toBe(true)
  stop()
})

test('关闭侧栏或退出剧情不让持续离线重新开始计时', () => {
  vi.useFakeTimers()
  const publish = vi.fn()
  const first = connectionNotice(publish)
  first.change({ connected: false, elapsed: 8900 })
  expect(publish).toHaveBeenLastCalledWith('正在重新连接')
  vi.advanceTimersByTime(1100)
  expect(publish).toHaveBeenLastCalledWith('离线')
  first.clear()
  publish.mockClear()
  const next = connectionNotice(publish)
  next.change({ connected: false, elapsed: 12000 })
  expect(publish).toHaveBeenCalledWith('离线')
  vi.advanceTimersByTime(500)
  expect(publish).toHaveBeenCalledTimes(1)
})
