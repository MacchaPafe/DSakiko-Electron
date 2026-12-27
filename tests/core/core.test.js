import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { offlineDownloadInfo } from '../../src/backend/conversation/offline-download-info.js'
import { Performance } from '../../src/backend/performance/interface.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'
import { HomeFlow, selectedModel } from '../../src/renderer/src/features/home/home-flow.js'
import {
  compactReceipts,
  acceptedTurn,
  replacementMaterial
} from '../../src/backend/conversation/receipts.js'
import { fingerprint } from '../../src/backend/core/support.js'
const cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export async function until(predicate) {
  for (let index = 0; index < 300; index += 1) {
    if (await predicate()) return
    await wait(5)
  }
  throw new Error('等待条件超时')
}
function response(turnId) {
  return {
    responseId: 'response-' + turnId,
    protocol: {},
    appendParts: [
      {
        id: 'part-' + turnId,
        kind: 'dialogue',
        lines: [
          {
            id: 'line-' + turnId,
            speakerId: 'sakiko',
            formId: 'default',
            text: '你好',
            translation: null,
            emotion: null,
            performance: { motion: 'auto', expression: 'auto' }
          }
        ]
      }
    ]
  }
}
async function fixture(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dsakiko-core-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const agent = {
    inspectContext: async () => ({ fit: 'fits' }),
    run: vi.fn(
      run ??
        (async (request, observer) => {
          await observer.onResponse(response(request.turnId))
          return { status: 'completed', usage: null }
        })
    )
  }
  const backend = await createCoreBackend({
    appDataRoot: path.join(directory, 'app'),
    resourceLibraryRoot: path.join(directory, 'library'),
    cacheRoot: path.join(directory, 'cache'),
    agent,
    scanReminders: false,
    performance: new Performance({ readingMsPerCharacter: 10, minimumReadingMs: 20 })
  })
  cleanups.push(() => backend.close())
  await backend.characters.save({
    id: 'sakiko',
    revision: 0,
    defaultFormId: 'default',
    forms: [
      {
        id: 'default',
        displayName: '祥子',
        description: '',
        avatar: null,
        themeColor: null,
        models: [],
        defaultModelId: null,
        voice: null
      }
    ],
    knowledgeMappings: [],
    extensions: {}
  })
  await backend.settings.saveConnection(
    {
      id: 'local',
      revision: 0,
      name: 'test',
      provider: 'openai-compatible',
      protocol: 'chat',
      baseUrl: 'http://127.0.0.1:9999/v1',
      attachmentTransport: 'inline',
      models: [{ id: 'test', declared: { contextTokens: 10000 }, overrides: {} }]
    },
    { kind: 'replace', secret: 'private-test-secret' }
  )
  await backend.settings.update({ generation: { connectionId: 'local', modelId: 'test' } })
  const chatId = await backend.conversations.createChat({
    title: 'test',
    characterIds: ['sakiko'],
    mode: 'single-character'
  })
  return { backend, chatId, agent, directory }
}
test('首轮受理失败不产生空聊天，成功后重试复用同一轮', async () => {
  const { backend, agent } = await fixture()
  const chat = { title: '首轮', mode: 'single-character', characterIds: ['sakiko'] }
  const submission = { text: '你好', attachments: [] }
  await expect(
    backend.conversations.createChatWithTurn(
      { ...chat, settings: { generation: { connectionId: 'missing' } } },
      submission,
      { requestId: 'failed-first' }
    )
  ).rejects.toHaveProperty('problem.code', 'model_unavailable')
  expect(await backend.conversations.listChats()).toHaveLength(1)
  const options = { requestId: 'new-first' }
  const first = await backend.conversations.createChatWithTurn(chat, submission, options)
  expect(await backend.conversations.createChatWithTurn(chat, submission, options)).toEqual(first)
  expect(await backend.conversations.listChats()).toHaveLength(2)
  await until(async () => !(await backend.conversations.getSnapshot(first.chatId)).activeTurnId)
  expect(agent.run).toHaveBeenCalledTimes(1)
})

test('首轮索引通知时已可订阅活跃轮次，另一个客户端能停止同一任务', async () => {
  const started = Promise.withResolvers()
  const { backend, agent } = await fixture(async (_request, _observer, signal) => {
    started.resolve(signal)
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    return { status: 'cancelled' }
  })
  const { conversations, store, performance } = backend
  const sequences = vi.spyOn(performance, 'createSequence')
  const activity = []
  cleanups.push(conversations.observeActivity((event) => activity.push(event.chats)))
  const commit = backend.characters.withExistingCharacters.bind(backend.characters)
  const release = Promise.withResolvers()
  const committed = Promise.withResolvers()
  // 暂停在真实存档提交之后、外层受理返回之前，另一客户端此时已能读到索引。
  vi.spyOn(backend.characters, 'withExistingCharacters').mockImplementationOnce(async (...args) => {
    const saved = await commit(...args)
    committed.resolve(saved)
    await release.promise
    return saved
  })
  const published = []
  cleanups.push(
    store.observePreviews(() => {
      const first = [...conversations.states.values()].find(
        (state) => state.chat.meta.extensions.acceptedRequests?.['subscribe-on-commit']
      )
      published.push(first?.active?.turnId)
    })
  )
  const creating = conversations.createChatWithTurn(
    { title: '首轮订阅', characterIds: ['sakiko'], mode: 'single-character' },
    { text: '你好', attachments: [] },
    { requestId: 'subscribe-on-commit' }
  )
  const snapshots = []
  try {
    const saved = await Promise.race([committed.promise, creating])
    expect((await store.list()).some((entry) => entry.id === saved.id)).toBe(true)
    cleanups.push(await conversations.observeUpdates(saved.id, (event) => snapshots.push(event)))
    expect(agent.run).not.toHaveBeenCalled()
  } finally {
    release.resolve()
  }
  const { chatId, turnId } = await creating
  const signal = await started.promise
  const snapshot = await conversations.getSnapshot(chatId)
  expect(published).toEqual([undefined, turnId])
  expect(snapshots[0].snapshot).toMatchObject({
    activeTurnId: turnId,
    admission: { canGenerate: false },
    presentation: { sequenceId: snapshot.presentation.sequenceId },
    chat: { revision: 1, turns: [{ id: turnId }] }
  })
  expect(sequences).toHaveBeenCalledTimes(1)
  expect(activity.at(-1)[chatId]).toBe('generation')
  await conversations.stopTurn(chatId, turnId)
  expect(signal.aborted).toBe(true)
})

test('加载途中首轮已提交，迟到读取复用已登记状态并释放临时引用', async () => {
  const { backend } = await fixture()
  const { conversations, store, performance, assets } = backend
  const load = store.loadProtected.bind(store)
  const sequences = vi.spyOn(performance, 'createSequence')
  const releaseOwner = vi.spyOn(assets, 'releaseWhenPossible')
  const waiting = Promise.withResolvers()
  const release = Promise.withResolvers()
  vi.spyOn(store, 'loadProtected').mockImplementationOnce(async (id, owner) => {
    waiting.resolve(owner)
    await release.promise
    return load(id, owner)
  })
  const requestId = 'late-first-load'
  const chatId = 'first-' + fingerprint(requestId).slice(0, 32)
  const pending = conversations.state(chatId)
  const owner = await waiting.promise
  try {
    await conversations.createChatWithTurn(
      { title: '在途读取', characterIds: ['sakiko'], mode: 'single-character' },
      { text: '你好', attachments: [] },
      { requestId }
    )
  } finally {
    release.resolve()
  }
  const current = conversations.states.get(chatId)
  expect(await pending).toBe(current)
  expect(conversations.states.get(chatId)).toBe(current)
  expect(releaseOwner).toHaveBeenCalledWith(owner)
  expect(sequences).toHaveBeenCalledTimes(1)
})

test('首轮存档失败不公开候选状态、通知或任务，回收序列后可用原请求重试', async () => {
  const { backend, agent } = await fixture()
  const { conversations, store, performance } = backend
  const previews = vi.fn()
  cleanups.push(store.observePreviews(previews))
  previews.mockClear()
  const chat = { title: '首轮失败', characterIds: ['sakiko'], mode: 'single-character' }
  const input = { text: '你好', attachments: [] }
  const options = { requestId: 'retry-after-write-failure' }
  const closed = vi.spyOn(performance, 'closeSequence')
  vi.spyOn(store, 'save').mockImplementationOnce(async (candidate) => {
    expect(conversations.states.has(candidate.id)).toBe(false)
    throw new Error('磁盘写入失败')
  })
  await expect(conversations.createChatWithTurn(chat, input, options)).rejects.toThrow(
    '磁盘写入失败'
  )
  expect(previews).not.toHaveBeenCalled()
  expect(conversations.states.size).toBe(0)
  expect(closed).toHaveBeenCalledTimes(1)
  expect(agent.run).not.toHaveBeenCalled()
  const accepted = await conversations.createChatWithTurn(chat, input, options)
  expect(await conversations.createChatWithTurn(chat, input, options)).toEqual(accepted)
  expect(agent.run).toHaveBeenCalledTimes(1)
})

test('全局回复语言应用到新旧对话，已有台词和旧存档设置原样保留', async () => {
  const { backend, chatId, agent } = await fixture()
  await backend.conversations.patchSettings(chatId, {
    generation: { language: 'Japanese', translationLanguage: 'Chinese', temperature: 0.5 }
  })
  const submission = { text: '你好', attachments: [] }
  await backend.conversations.createTurn(chatId, submission, {
    requestId: 'before-language-change'
  })
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  const before = (await backend.conversations.getSnapshot(chatId)).chat.turns[0]
  expect(agent.run.mock.lastCall[0].options).toMatchObject({
    language: 'Japanese',
    translationLanguage: 'Chinese'
  })

  await backend.settings.update({ generation: { language: 'Chinese', translationLanguage: null } })
  await backend.conversations.createTurn(chatId, submission, { requestId: 'after-language-change' })
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  const { chat } = await backend.conversations.getSnapshot(chatId)
  expect(chat.turns[0]).toEqual(before)
  expect(chat.turns[1].meta.generation).toMatchObject({
    language: 'Chinese',
    translationLanguage: null,
    temperature: 0.5
  })
  expect(chat.meta.settings.generation).toMatchObject({
    language: 'Japanese',
    translationLanguage: 'Chinese'
  })
  const { chatId: newChatId } = await backend.conversations.createChatWithTurn(
    { title: '全中文首轮', characterIds: ['sakiko'], mode: 'single-character' },
    submission,
    { requestId: 'first-chinese-reply' }
  )
  await until(async () => !(await backend.conversations.getSnapshot(newChatId)).activeTurnId)
  expect(agent.run.mock.lastCall[0].options).toMatchObject({
    language: 'Chinese',
    translationLanguage: null
  })
})

test('删除角色后已受理轮次完成，历史保留原名，原 ID 恢复后可续聊', async () => {
  let finish
  const ready = new Promise((resolve) => {
    finish = resolve
  })
  const { backend, chatId } = await fixture(async (request, observer) => {
    await ready
    await observer.onResponse(response(request.turnId))
    return { status: 'completed', usage: null }
  })
  const role = await backend.characters.get('sakiko')
  const submission = { text: '你好', attachments: [] }
  const turnId = await backend.conversations.createTurn(chatId, submission, {
    requestId: 'before-delete'
  })
  try {
    await backend.characters.delete(role.id, role.revision)
    expect((await backend.conversations.getSnapshot(chatId)).participantIssue).toBeNull()
  } finally {
    finish()
  }
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  const ended = await backend.conversations.getSnapshot(chatId)
  expect(ended.executions).toContainEqual(expect.objectContaining({ turnId, state: 'finished' }))
  expect(ended.participantIssue).toEqual({
    code: 'missing-characters',
    characters: [{ id: 'sakiko', name: '祥子' }]
  })
  await expect(
    backend.conversations.createTurn(chatId, submission, { requestId: 'after-delete' })
  ).rejects.toHaveProperty('problem.code', 'character_missing')
  await backend.characters.save({ ...role, revision: 0 })
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).participantIssue)
})

test('无客户端继续推进；持久受理身份防止重复执行', async () => {
  const { backend, chatId, agent, directory } = await fixture()
  const submission = { text: '你好', attachments: [] }
  const turnId = await backend.conversations.createTurn(chatId, submission, { requestId: 'first' })
  expect(await backend.conversations.createTurn(chatId, submission, { requestId: 'first' })).toBe(
    turnId
  )
  await expect(
    backend.conversations.createTurn(
      chatId,
      { ...submission, text: 'different' },
      { requestId: 'first' }
    )
  ).rejects.toMatchObject({ problem: { code: 'request_conflict' } })
  await until(
    async () =>
      (await backend.conversations.getSnapshot(chatId)).executions[0]?.state === 'finished'
  )
  expect(agent.run).toHaveBeenCalledTimes(1)
  expect((await backend.conversations.getSnapshot(chatId)).admission.canGenerate).toBe(true)
  await backend.close()
  const restarted = await createCoreBackend({
    appDataRoot: path.join(directory, 'app'),
    resourceLibraryRoot: path.join(directory, 'library'),
    cacheRoot: path.join(directory, 'cache'),
    agent,
    scanReminders: false
  })
  cleanups.push(() => restarted.close())
  expect((await restarted.conversations.getSnapshot(chatId)).chat.turns).toHaveLength(1)
  expect((await restarted.conversations.getSnapshot(chatId)).executions).toEqual([])
})
test('保存失败保留内存结果，retrySave 不重跑模型', async () => {
  const { backend, chatId, agent } = await fixture()
  const originalSave = backend.store.save.bind(backend.store)
  let count = 0
  backend.store.save = async (value, options) => {
    count += 1
    if (count > 1) throw new Error('disk failed')
    return originalSave(value, options)
  }
  await backend.conversations.createTurn(
    chatId,
    { text: 'hi', attachments: [] },
    { requestId: 'save-failure' }
  )
  await until(
    async () => (await backend.conversations.getSnapshot(chatId)).persistence.state === 'failed'
  )
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  expect((await backend.conversations.getSnapshot(chatId)).chat.turns[0].messages).toHaveLength(2)
  backend.store.save = originalSave
  await backend.conversations.retrySave(chatId)
  expect(agent.run).toHaveBeenCalledTimes(1)
  expect((await backend.store.load(chatId)).chat.turns[0].messages).toHaveLength(2)
})
test('多客户端回答同一交互，只有一个答案进入自动轮', async () => {
  const { backend, chatId, agent } = await fixture(async (request, observer, signal) => {
    if (request.input.message.source.kind === 'manual') {
      const responseId = 'tool-response'
      await observer.onResponse({
        responseId,
        protocol: {},
        appendParts: [
          {
            id: 'call-part',
            kind: 'tool-call',
            callId: 'call-one',
            toolName: 'ask_user',
            arguments: { question: '选哪个？' },
            protocol: {}
          }
        ]
      })
      const outcome = await request.tools
        .find((item) => item.name === 'ask_user')
        .execute(
          { question: '选哪个？' },
          { turnId: request.turnId, assistantMessageId: responseId, callId: 'call-one' },
          signal
        )
      await observer.onToolResult({
        id: 'tool-result',
        kind: 'tool-result',
        assistantMessageId: responseId,
        callId: 'call-one',
        origin: 'tool',
        outcome,
        extensions: {}
      })
    }
    await observer.onResponse(response(request.turnId))
    return { status: 'completed', usage: null }
  })
  await backend.conversations.setTools(chatId, { enabled: ['ask_user'] })
  const turnId = await backend.conversations.createTurn(
    chatId,
    { text: '问我', attachments: [] },
    { requestId: 'question' }
  )
  await until(async () => (await backend.interactions.list()).pending.length === 1)
  const requestId = turnId + ':call-one'
  const results = await Promise.allSettled([
    backend.interactions.complete({
      requestId,
      status: 'succeeded',
      value: { kind: 'answered', answer: 'A' }
    }),
    backend.interactions.complete({
      requestId,
      status: 'succeeded',
      value: { kind: 'answered', answer: 'B' }
    })
  ])
  expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
  await until(async () => (await backend.conversations.getSnapshot(chatId)).chat.turns.length === 2)
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  expect(agent.run).toHaveBeenCalledTimes(2)
})
test('真实 HTTP/WS 与前端封装；凭据隔离和路由白名单', async () => {
  const { backend, chatId } = await fixture()
  const server = await startHttpServer(backend)
  cleanups.push(() => server.close())
  const client = createBackendClient({ ...server, WebSocket })
  cleanups.push(() => client.close())
  expect(await client.recognition.getState()).toMatchObject({ state: 'idle', requestId: null })
  expect(await client.recognition.cancel('nonexistent')).toBe(false)
  await expect(client.recognition.prepare()).rejects.toHaveProperty(
    'problem.code',
    'runtime_not_installed'
  )
  await expect(client.call('recognition', 'startChild', ['/tmp/model'])).rejects.toHaveProperty(
    'problem.code',
    'method_not_found'
  )
  const snapshots = []
  const activitySnapshots = []
  const stop = client.conversations.observe(chatId, (snapshot) => snapshots.push(snapshot))
  const stopActivity = client.conversations.observeActivity((snapshot) =>
    activitySnapshots.push(snapshot)
  )
  cleanups.push(stop, stopActivity)
  await until(() => snapshots.length > 0 && activitySnapshots.length > 0)
  expect(activitySnapshots[0].chats).toEqual({})
  const turnId = await client.conversations.createTurn(
    chatId,
    { text: 'http', attachments: [] },
    { requestId: 'http' },
    snapshots.at(-1).history.hash
  )
  await until(() =>
    snapshots.some((snapshot) =>
      snapshot.executions.some((item) => item.turnId === turnId && item.state === 'finished')
    )
  )
  await until(() => Object.keys(activitySnapshots.at(-1)?.chats ?? {}).length === 0)
  expect(activitySnapshots.some((snapshot) => Boolean(snapshot.chats?.[chatId]))).toBe(true)
  expect(JSON.stringify(await client.settings.listConnections())).not.toContain(
    'private-test-secret'
  )
  const settings = await client.settings.get()
  const changed = await client.settings.set('display.theme', 'dark', {
    expectedRevision: settings.revision
  })
  const updated = await client.settings.update(
    { generation: { temperature: 0.4 }, display: { frameRate: 30 } },
    { expectedRevision: changed.revision }
  )
  expect(updated.display).toMatchObject({ theme: 'dark', frameRate: 30 })
  expect(await client.settings.get('generation.temperature')).toBe(0.4)
  await expect(client.settings.set('generation.temperature', 100)).rejects.toHaveProperty(
    'problem.code',
    'invalid_settings'
  )
  await expect(
    client.settings.set('display.theme', 'light', {
      expectedRevision: settings.revision
    })
  ).rejects.toHaveProperty('problem.code', 'revision_conflict')
  await expect(client.call('settings', 'save', [settings])).rejects.toHaveProperty(
    'problem.code',
    'method_not_found'
  )
  const denied = await fetch(server.baseUrl + '/api/v1/call/settings/get', {
    method: 'POST',
    body: '{}'
  })
  expect((await denied.json()).problem.code).toBe('unauthorized')
  const privateCall = await fetch(server.baseUrl + '/api/v1/call/settings/resolveConnection', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + server.token },
    body: JSON.stringify({ args: [] })
  })
  expect((await privateCall.json()).problem.code).toBe('method_not_found')
})
test('停止保留当前句，逻辑结束前拒绝下一轮；不依赖客户端回执', async () => {
  const { backend, chatId } = await fixture(async (request, observer, signal) => {
    const update = response(request.turnId)
    update.appendParts[0].lines[0].text = '这段文字保证停止时当前句尚未结束。'
    await observer.onResponse(update)
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')), {
        once: true
      })
    })
  })
  const turnId = await backend.conversations.createTurn(
    chatId,
    { text: 'go', attachments: [] },
    { requestId: 'stop' }
  )
  await until(
    async () => (await backend.conversations.getSnapshot(chatId)).presentation.lines.length === 1
  )
  await backend.conversations.stopTurn(chatId, turnId)
  expect((await backend.conversations.getSnapshot(chatId)).executions[0].state).toBe('terminated')
  await expect(
    backend.conversations.createTurn(
      chatId,
      { text: 'next', attachments: [] },
      { requestId: 'blocked' }
    )
  ).rejects.toMatchObject({ problem: { code: 'chat_busy' } })
  await until(async () => (await backend.conversations.getSnapshot(chatId)).admission.canGenerate)
})
test('初始保存失败不启动模型；并发存档更新不能覆盖较新版本', async () => {
  const { backend, chatId, agent } = await fixture()
  const save = backend.store.save.bind(backend.store)
  backend.store.save = async () => {
    throw new Error('disk failed')
  }
  await expect(
    backend.conversations.createTurn(
      chatId,
      { text: 'hi', attachments: [] },
      { requestId: 'not-admitted' }
    )
  ).rejects.toThrow('disk failed')
  expect(agent.run).not.toHaveBeenCalled()
  expect((await backend.conversations.getSnapshot(chatId)).chat.turns).toHaveLength(0)
  backend.store.save = save
  const loaded = (await backend.store.load(chatId)).chat
  const results = await Promise.allSettled([
    save({ ...loaded, title: 'A' }),
    save({ ...loaded, title: 'B' })
  ])
  expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
  expect(results.find((item) => item.status === 'rejected').reason.problem.code).toBe(
    'revision_conflict'
  )
})
test('重生成请求重试及删除历史后的旧请求均不重跑', async () => {
  const { backend, chatId, agent } = await fixture()
  const input = { text: 'hi', attachments: [] }
  const first = await backend.conversations.createTurn(chatId, input, { requestId: 'original' })
  await until(async () => (await backend.conversations.getSnapshot(chatId)).admission.canGenerate)
  const second = await backend.conversations.recreateTurn(chatId, first, {
    requestId: 'regenerate'
  })
  expect(await backend.conversations.recreateTurn(chatId, first, { requestId: 'regenerate' })).toBe(
    second
  )
  await until(async () => (await backend.conversations.getSnapshot(chatId)).admission.canGenerate)
  await backend.conversations.rollback(
    chatId,
    null,
    (await backend.conversations.getSnapshot(chatId)).history.turns
  )
  expect(await backend.conversations.createTurn(chatId, input, { requestId: 'original' })).toBe(
    first
  )
  expect((await backend.conversations.getSnapshot(chatId)).chat.turns).toHaveLength(0)
  expect(agent.run).toHaveBeenCalledTimes(2)
})
test('增量订阅与全量订阅一致，保留未编辑轮次，回溯和重连后都能恢复', async () => {
  const { backend, chatId } = await fixture()
  const server = await startHttpServer(backend)
  cleanups.push(() => server.close())
  const sockets = []
  class CapturedSocket extends WebSocket {
    constructor(url) {
      super(url)
      sockets.push(this)
    }
  }
  const client = createBackendClient({ ...server, WebSocket: CapturedSocket })
  cleanups.push(() => client.close())
  let latest, full
  client.conversations.observe(
    chatId,
    (s) => {
      latest = s
    },
    { historyDeltas: true }
  )
  client.conversations.observe(chatId, (s) => {
    full = s
  })
  async function verify() {
    const expected = await client.conversations.getSnapshot(chatId)
    await until(
      () => latest?.revision === expected.revision && full?.revision === expected.revision
    )
    expect(latest).toEqual(expected)
    expect(full).toEqual(expected)
  }
  await verify()
  for (const text of ['第一轮', '第二轮']) {
    await client.conversations.createTurn(
      chatId,
      { text, attachments: [] },
      { requestId: text },
      (await client.conversations.getSnapshot(chatId)).history.hash
    )
    await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  }
  await verify()
  const [first, second] = latest.chat.turns
  await client.conversations.editHistory(chatId, {
    kind: 'user',
    turnId: first.id,
    messageId: first.messages[0].id,
    previousContent: first.messages[0].content,
    content: { text: '改写第一轮', attachments: [] }
  })
  await verify()
  expect(latest.chat.turns[1]).toBe(second)
  expect(first.messages[0].content.text).toBe('第一轮')
  await client.conversations.rollback(chatId, first.id, latest.history.turns.slice(1))
  await verify()
  sockets[0].close()
  await client.conversations.rollback(chatId, null, latest.history.turns)
  await until(() => sockets.length >= 2 && latest.chat.turns.length === 0)
  await verify()
})

test('WebSocket 断线重连读取最新快照，不停止后端任务', async () => {
  const { backend, chatId } = await fixture()
  const server = await startHttpServer(backend)
  cleanups.push(() => server.close())
  const sockets = []
  class CapturedSocket extends WebSocket {
    constructor(url) {
      super(url)
      sockets.push(this)
    }
  }
  const client = createBackendClient({ ...server, WebSocket: CapturedSocket })
  cleanups.push(() => client.close())
  const snapshots = []
  cleanups.push(client.conversations.observe(chatId, (value) => snapshots.push(value)))
  await until(() => snapshots.length > 0)
  sockets[0].close()
  await backend.conversations.createTurn(
    chatId,
    { text: 'offline', attachments: [] },
    { requestId: 'offline' }
  )
  await until(
    () =>
      sockets.length >= 2 && snapshots.some((value) => value.executions[0]?.state === 'finished')
  )
})
test.each([true, false])(
  '流式首句提前提交，最终朗读输入匹配时才接管临时任务（匹配 %s）',
  async (matches) => {
    const finish = Promise.withResolvers()
    const { backend, chatId } = await fixture(async (request, observer) => {
      const update = response(request.turnId)
      const final = update.appendParts[0].lines[0]
      observer.onFirstLine({ ...final, text: matches ? final.text : '临时台词' })
      await finish.promise
      await observer.onResponse(update)
      return { status: 'completed' }
    })
    backend.characters.resolveVoice = async () => ({ voice: {} })
    backend.speech.submit = vi.fn(async ({ text }) => text)
    backend.speech.cancel = vi.fn(async () => {})
    backend.speech.releaseTask = vi.fn(async () => {})
    const { asset } = await backend.assets.importAsset(
      { kind: 'bytes', name: 'voice.wav', mediaType: 'audio/wav', bytes: Buffer.from('voice') },
      'test-source',
      'audio'
    )
    backend.speech.waitForResult = vi.fn(async () => ({
      status: 'succeeded',
      audio: { asset, durationMs: 20 }
    }))
    const chats = backend.conversations
    await chats.setSpeechOptions(chatId, { enabled: true })
    await chats.createTurn(chatId, { text: '你好', attachments: [] }, { requestId: 'first-line' })
    try {
      await until(() => backend.speech.submit.mock.calls.length === 1)
      const snapshot = await chats.getSnapshot(chatId)
      expect(snapshot.chat.turns[0].messages.some((m) => m.kind === 'assistant')).toBe(false)
      expect(backend.speech.waitForResult).not.toHaveBeenCalled()
    } finally {
      finish.resolve()
    }
    await until(async () => !(await chats.getSnapshot(chatId)).activeTurnId)
    expect(backend.speech.submit).toHaveBeenCalledTimes(matches ? 1 : 2)
    expect(backend.speech.waitForResult).toHaveBeenCalledTimes(1)
    if (!matches) expect(backend.speech.cancel).toHaveBeenCalledWith(['临时台词'])
  }
)

test('单人对话第二句仍在合成时，首句音频已经进入当前演出', async () => {
  const { backend, chatId } = await fixture(async (request, observer) => {
    const update = response(request.turnId)
    const lines = update.appendParts[0].lines
    lines.push({ ...lines[0], id: 'second', text: '下一句' })
    await observer.onResponse(update)
    return { status: 'completed' }
  })
  const { asset } = await backend.assets.importAsset(
    { kind: 'bytes', name: 'voice.wav', mediaType: 'audio/wav', bytes: Buffer.from('voice') },
    'test-source',
    'audio'
  )
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  backend.characters.resolveVoice = async () => ({ voice: {} })
  backend.speech.submit = async ({ text }) => text
  backend.speech.waitForResult = vi.fn((text) => (text === '你好' ? first : second).promise)
  const chats = backend.conversations
  await chats.setSpeechOptions(chatId, { enabled: true })
  await chats.createTurn(chatId, { text: '你好', attachments: [] }, { requestId: 'two-lines' })
  try {
    await until(() => backend.speech.waitForResult.mock.calls.length === 2)
    const { presentation } = await chats.getSnapshot(chatId)
    const audio = { asset, durationMs: 1000 }
    first.resolve({ status: 'succeeded', audio })
    await until(async () => {
      const progress = await backend.performance.getProgress(presentation.sequenceId)
      return progress.current?.guide.audio?.asset.id === asset.id
    })
    expect(
      (await backend.performance.getProgress(presentation.sequenceId)).current.guide.text
    ).toBe('你好')
  } finally {
    first.resolve({ status: 'cancelled' })
    second.resolve({ status: 'cancelled' })
  }
})

test('音频失败按无声放行，不终止轮次组', async () => {
  const { backend, chatId } = await fixture()
  backend.characters.resolveVoice = async () => ({ voice: {}, selected: 'default', problems: [] })
  backend.speech.submit = async () => 'fake-task'
  const synthesis = Promise.withResolvers()
  backend.speech.waitForResult = () => synthesis.promise
  await backend.conversations.setSpeechOptions(chatId, { enabled: true })
  await backend.conversations.createTurn(
    chatId,
    { text: 'hi', attachments: [] },
    { requestId: 'tts' }
  )
  try {
    await until(
      async () =>
        (await backend.conversations.getSnapshot(chatId)).executions[0]?.phase === 'speech'
    )
  } finally {
    synthesis.resolve({
      status: 'failed',
      problem: { code: 'tts_failed', message: 'failed', retryable: false }
    })
  }
  await until(async () => !(await backend.conversations.getSnapshot(chatId)).activeTurnId)
  const snapshot = await backend.conversations.getSnapshot(chatId)
  expect(snapshot.executions[0].state).toBe('finished')
  expect(snapshot.audioProblems).toHaveLength(1)
})
test('世界书工具注入固定调用来源，不允许模型自报范围或身份', async () => {
  const { backend, chatId } = await fixture()
  const query = vi.fn(async () => [])
  const tools = await backend.tools.resolve(
    chatId,
    { enabled: [] },
    { hostCapabilities: [] },
    query
  )
  const tool = tools[0]
  const parameters = {
    character: '祥子',
    kind: 'event',
    text: '问题',
    tokenBudget: 100
  }
  const context = { turnId: 'turn', assistantMessageId: 'assistant', callId: 'call' }
  const signal = new AbortController().signal
  await tool.execute(parameters, context, signal)
  expect(query).toHaveBeenCalledExactlyOnceWith(parameters, { kind: 'tool-query', context }, signal)
  expect(tool.parametersSchema.additionalProperties).toBe(false)
  expect(Object.keys(tool.parametersSchema.properties)).not.toContain('origin')
})

test('人物编辑和人格切换只影响下一轮，资料快照可保存恢复且无临时控制消息', async () => {
  let release
  let entered
  const started = new Promise((resolve) => {
    entered = resolve
  })
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const { backend, chatId, agent } = await fixture(async (request, observer) => {
    entered()
    await gate
    const update = response(request.turnId)
    update.appendParts[0].lines[0].formId = request.characters[0].formId
    await observer.onResponse(update)
    return { status: 'completed', usage: null }
  })
  let definition = await backend.characters.get('sakiko')
  definition.forms[0].displayName = '黑祥'
  definition.forms[0].description = '原来的设定'
  definition.forms.push({
    ...structuredClone(definition.forms[0]),
    id: 'white',
    displayName: '白祥',
    description: '白祥设定'
  })
  await backend.characters.save(definition)
  await backend.conversations.createTurn(
    chatId,
    { text: '开始', attachments: [] },
    { requestId: 'frozen-1' }
  )
  await started
  definition = await backend.characters.get('sakiko')
  definition.forms[1].description = '新的白祥设定'
  await backend.characters.save(definition)
  await expect(
    backend.conversations.setCharacterSelection(chatId, 'sakiko', { formId: 'white' })
  ).rejects.toHaveProperty('problem.code', 'character_busy')
  const frozen = agent.run.mock.calls[0][0]
  expect(frozen.characters[0]).toMatchObject({ name: '祥子', formId: 'default' })
  expect(frozen.characters[0].forms[1].description).toBe('白祥设定')
  release()
  await until(async () => (await backend.conversations.getSnapshot(chatId)).admission.canGenerate)
  await backend.conversations.setCharacterSelection(chatId, 'sakiko', { formId: 'white' })
  await backend.conversations.createTurn(
    chatId,
    { text: '继续', attachments: [] },
    { requestId: 'frozen-2' }
  )
  await until(async () => (await backend.conversations.getSnapshot(chatId)).admission.canGenerate)
  const next = agent.run.mock.calls[1][0]
  expect(next.characters[0]).toMatchObject({ name: '祥子', formId: 'white' })
  expect(next.characters[0].forms[1].description).toBe('新的白祥设定')
  const chat = (await backend.conversations.getSnapshot(chatId)).chat
  expect(chat.turns[0].meta.characterContext.characters[0].forms).toEqual([
    { id: 'default', displayName: '黑祥', description: '原来的设定' }
  ])
  expect(chat.turns[1].meta.characterContext.characters[0].forms).toEqual([
    { id: 'white', displayName: '白祥', description: '新的白祥设定' }
  ])
  const impact = await backend.characters.previewFormDeletion('sakiko', 'default')
  await backend.characters.deleteForm('sakiko', 'default', 'white', impact.stamp)
  const replay = await backend.conversations.getReplayMaterials(chatId, {
    kind: 'turn',
    turnId: chat.turns[0].id
  })
  expect(replay.scene.slots[0].displayName).toBe('黑祥')
  const archived = structuredClone(chat)
  archived.meta.settings.characters.sakiko = {
    formId: 'default',
    modelOverrides: { default: null }
  }
  const importedId = await backend.conversations.saveCopy(archived)
  const imported = (await backend.conversations.getSnapshot(importedId)).chat
  expect(imported.meta.settings.characters.sakiko).toEqual({
    formId: 'white',
    modelOverrides: { white: null }
  })
  expect(imported.turns[0].meta.replayScene.slots[0].displayName).toBe('黑祥')
  expect(JSON.stringify(chat)).not.toContain('runtime_controls')
  expect(
    backend.conversations.history(JSON.parse(JSON.stringify(chat)))[1].characterContext
  ).toEqual(chat.turns[1].meta.characterContext)
})

test('角色名跨人格保持稳定，添加和修改均拒绝重名', async () => {
  const { backend } = await fixture()
  const original = await backend.characters.get('sakiko')
  await expect(
    backend.characters.save({ ...original, id: 'other', revision: 0 })
  ).rejects.toMatchObject({ problem: { code: 'duplicate_character_name' } })
  const other = await backend.characters.save({
    ...original,
    id: 'other',
    revision: 0,
    name: '爱音'
  })
  await expect(backend.characters.save({ ...other, name: ' 祥子 ' })).rejects.toMatchObject({
    problem: { code: 'duplicate_character_name' }
  })
  expect((await backend.characters.get('other')).name).toBe('爱音')
})

test('连接草稿测试不持久化，部分保存保留对话的其他设置', async () => {
  const { backend, chatId } = await fixture()
  const [saved] = await backend.settings.listConnections()
  const probe = vi.fn(async (connection) => {
    expect(backend.settings.credential(connection.credentialScope)).toBe('new-draft-key')
    expect(connection.modelId).toBe('draft-model')
  })
  backend.settings.probe = probe
  const draft = { ...saved, models: [{ id: 'draft-model', declared: {}, overrides: {} }] }
  expect(
    await backend.settings.checkConnectionDraft(
      draft,
      {
        kind: 'replace',
        secret: 'new-draft-key'
      },
      'draft-model'
    )
  ).toEqual({ reachable: true, problems: [] })
  expect(probe).toHaveBeenCalledOnce()
  expect(backend.settings.scopes.size).toBe(0)
  expect(await backend.settings.listConnections()).toEqual([saved])

  await backend.conversations.patchSettings(chatId, { generation: { translationLanguage: null } })
  await backend.conversations.patchSettings(chatId, { generation: { temperature: 0.5 } })
  await backend.conversations.patchSettings(chatId, {
    generation: { connectionId: 'local', modelId: 'test' }
  })
  await expect(
    backend.conversations.patchSettings(chatId, { generation: { connectionId: 'local' } })
  ).rejects.toMatchObject({ problem: { code: 'invalid_settings' } })
  const { chat } = await backend.store.load(chatId)
  expect(chat.meta.settings.generation).toMatchObject({
    translationLanguage: null,
    temperature: 0.5,
    connectionId: 'local',
    modelId: 'test'
  })
})

test('自有连接存在时禁止使用 UP，删除最后一个自有连接后恢复兜底', async () => {
  const { backend } = await fixture()
  const [local] = await backend.settings.listConnections()
  await backend.settings.saveConnection(
    { ...local, id: 'builtin-up', revision: 0 },
    { kind: 'replace', secret: 'fixture-up-key' }
  )
  expect(await backend.settings.connectionAvailability()).toEqual({ builtin: false })
  await expect(
    backend.settings.resolveConnection(
      { connectionId: 'builtin-up', modelId: 'test' },
      { allowBuiltin: true }
    )
  ).rejects.toMatchObject({ problem: { code: 'model_unavailable' } })
  await backend.settings.deleteConnection(local.id, local.revision)
  expect(await backend.settings.connectionAvailability()).toEqual({ builtin: true })
  expect(
    await backend.settings.resolveConnection(
      { connectionId: 'old-deleted-id' },
      { allowBuiltin: true }
    )
  ).toMatchObject({ connectionId: 'builtin-up', modelId: 'test' })
})

test('小剧场首句就绪即进入演出，纯动作台词无声，后续合成使用全局节奏', async () => {
  const { backend, agent } = await fixture()
  const partner = await backend.characters.get('sakiko')
  partner.id = 'tomori'
  partner.name = '灯'
  partner.revision = 0
  await backend.characters.save(partner)
  agent.run.mockImplementation(async (request, observer) => {
    const part = response(request.turnId)
    const first = part.appendParts[0].lines[0]
    first.text = '（小声【低头】）『我在』'
    part.appendParts[0].lines.push(
      { ...first, id: 'action', text: '[抬头]……' },
      { ...first, id: 'second', speakerId: 'tomori', text: '我想说（等一下' }
    )
    await observer.onResponse(part)
    return { status: 'completed' }
  })
  const chats = backend.conversations
  const id = await chats.createChat({
    title: '排练',
    mode: 'scripted-dialogue',
    characterIds: ['sakiko', 'tomori'],
    settings: { speech: { enabled: true, speed: 1.2, v5Speed: 1.15, sentencePauseMs: 300 } }
  })
  const gates = [Promise.withResolvers(), Promise.withResolvers()]
  backend.characters.resolveVoice = async () => ({ voice: {} })
  const submit = vi.fn(async ({ text }) => text)
  backend.speech.submit = submit
  backend.speech.waitForResult = (task) => gates[Number(task !== '我在')].promise
  const phase = async () => (await chats.getSnapshot(id)).executions.at(-1)?.phase
  try {
    await chats.generateScenario(id, { requestId: 'stage-phases' })
    await until(async () => submit.mock.calls.length === 2 && (await phase()) === 'speech')
    expect(submit.mock.calls.map(([request]) => request.text).sort()).toEqual(
      ['我在', '我想说（等一下'].sort()
    )
    for (const [request] of submit.mock.calls)
      expect(request).toMatchObject({ speed: 0.88, v5Speed: 1, sentencePauseMs: 500 })
    gates[0].resolve({ status: 'cancelled' })
    await until(async () => (await phase()) === 'presentation')
    const snapshot = await chats.getSnapshot(id)
    expect(snapshot.activeTurnId).toBeTruthy()
    const lines = snapshot.chat.turns[0].messages
      .flatMap((m) => m.parts ?? [])
      .flatMap((p) => p.lines ?? [])
    expect(lines[1]).toMatchObject({ text: '[抬头]……', spoken: { text: '' }, audio: null })
    expect(snapshot.audioProblems).toEqual([])
  } finally {
    for (const gate of gates) gate.resolve({ status: 'cancelled' })
  }
  await until(async () => !(await chats.getSnapshot(id)).activeTurnId)
  expect((await chats.getReplayMaterials(id, { kind: 'script' })).guides).toHaveLength(3)
})

test('小剧场允许空情境；新剧本提交前失败或取消均保留已保存的整场', async () => {
  const { backend, agent } = await fixture()
  const partner = await backend.characters.get('sakiko')
  partner.id = 'anon'
  partner.name = '爱音'
  partner.revision = 0
  partner.forms[0].displayName = '爱音'
  await backend.characters.save(partner)
  const chats = backend.conversations
  const id = await chats.createChat({
    mode: 'scripted-dialogue',
    characterIds: ['sakiko', 'anon'],
    title: '排练'
  })
  const capabilities = backend.characters.acquireCapabilities.bind(backend.characters)
  vi.spyOn(backend.characters, 'acquireCapabilities').mockImplementation(async (...args) => {
    const role = await capabilities(...args)
    const motionDirections = { nod: ['C'], smile: ['C', 'L'], wave: ['R'] }
    const motions = Object.keys(motionDirections).map((id) => ({ id, description: id }))
    return {
      ...role,
      modelVersion: 'v3',
      motionDirections,
      performances: {
        ...role.performances,
        motions,
        presets: motions.map(({ id }) => ({ motion: id, expression: 'auto' }))
      }
    }
  })
  await chats.patchSettings(id, { presentation: { orientation: 'face-to-face' } })
  const first = await chats.generateScenario(id, { requestId: 'first-script' }, null)
  const completed = () => until(async () => !(await chats.getSnapshot(id)).activeTurnId)
  await completed()
  const participants = agent.run.mock.calls[0][0].characters
  expect(participants.map((role) => role.performances.motions.map(({ id }) => id))).toEqual([
    ['smile'],
    ['wave']
  ])
  expect(participants.map((role) => role.performances.presets.map(({ motion }) => motion))).toEqual(
    [['smile'], ['wave']]
  )
  // 导入的剧场可以包含多轮；整场回放和整场替换覆盖所有轮次。
  const last = await chats.generateScenario(id, { requestId: 'older-second-turn' })
  await completed()
  const original = (await backend.store.load(id)).chat.turns
  expect(original.map((turn) => turn.id)).toEqual([first, last])
  expect((await chats.getReplayMaterials(id, { kind: 'script' })).guides).toHaveLength(2)
  await expect(
    chats.generateScenario(id, { requestId: 'stale-first' }, null)
  ).rejects.toHaveProperty('problem.code', 'script_exists')
  agent.run.mockImplementationOnce(async (request, observer) => {
    await observer.onResponse(response(request.turnId))
    throw Error('生成中断')
  })
  await chats.generateScenario(id, { requestId: 'failure' }, last)
  await completed()
  expect((await backend.store.load(id)).chat.turns).toEqual(original)
  agent.run.mockImplementationOnce(async (request, observer) => {
    const invalid = response(request.turnId)
    invalid.appendParts[0].lines[0].speakerId = 'unknown'
    await observer.onResponse(invalid)
    return { status: 'completed' }
  })
  await chats.generateScenario(id, { requestId: 'invalid-speaker' }, last)
  await completed()
  expect((await backend.store.load(id)).chat.turns).toEqual(original)
  const save = backend.store.save.bind(backend.store)
  const failingSave = vi.spyOn(backend.store, 'save').mockImplementation((chat, options) => {
    if (chat.turns.at(-1)?.meta.requestId === 'disk-failure') throw Error('保存失败')
    return save(chat, options)
  })
  await chats.generateScenario(id, { requestId: 'disk-failure' }, last)
  await completed()
  failingSave.mockRestore()
  expect((await backend.store.load(id)).chat.turns).toEqual(original)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  agent.run.mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
    return { status: 'completed' }
  })
  const cancelled = await chats.generateScenario(id, { requestId: 'cancel' }, last)
  await entered.promise
  await chats.stopTurn(id, cancelled)
  release.resolve()
  await completed()
  expect((await backend.store.load(id)).chat.turns).toEqual(original)
  const next = await chats.generateScenario(id, { requestId: 'success' }, last)
  await completed()
  expect((await backend.store.load(id)).chat.turns.map((turn) => turn.id)).toEqual([next])
  const replay = await chats.getReplayMaterials(id, { kind: 'turn', turnId: next })
  expect(replay.scene.slots.map((slot) => slot.id)).toEqual(['sakiko', 'anon'])
  expect(replay.defaultPerformances).toHaveLength(2)
})

test('CharacterCatalog.get 从模型入口与来源派生 version，且不持久化到 characters.json', async () => {
  const { backend, directory } = await fixture()
  const v2Dir = path.join(directory, 'local-v2')
  const v3Dir = path.join(directory, 'local-v3')
  await mkdir(v2Dir, { recursive: true })
  await mkdir(v3Dir, { recursive: true })
  await writeFile(path.join(v2Dir, 'model.json'), '{}')
  await writeFile(path.join(v3Dir, 'custom.model3.json'), '{}')

  const saved = await backend.assets.using({}, async (owner) => {
    const v2Asset = (
      await backend.assets.importAsset(
        { kind: 'local-directory', path: v2Dir, entry: 'model.json' },
        owner,
        'live2d'
      )
    ).asset
    const v3Asset = (
      await backend.assets.importAsset(
        { kind: 'local-directory', path: v3Dir, entry: 'custom.model3.json' },
        owner,
        'live2d'
      )
    ).asset
    const fallbackAsset = (
      await backend.assets.importAsset(
        {
          kind: 'bytes',
          name: 'archive.bin',
          mediaType: 'application/octet-stream',
          bytes: Buffer.from('{}')
        },
        owner,
        'model'
      )
    ).asset

    const role = await backend.characters.get('sakiko')
    role.forms[0].models = [
      {
        id: 'local-v2',
        name: '本地 V2',
        version: 'v3',
        source: { kind: 'local', id: 'local-1' },
        presentation: { model: v2Asset, mapping: null }
      },
      {
        id: 'local-v3',
        name: '本地 V3',
        source: { kind: 'local', id: 'local-2' },
        presentation: { model: v3Asset, mapping: null }
      },
      {
        id: 'online-v2',
        name: '在线 V2',
        source: { kind: 'bestdori', id: '1:a' },
        presentation: { model: fallbackAsset, mapping: null }
      },
      {
        id: 'online-v3',
        name: '在线 V3',
        source: { kind: 'modelscope', id: '1:b' },
        presentation: { model: fallbackAsset, mapping: null }
      },
      {
        id: 'unknown-ver',
        name: '未知版本',
        presentation: { model: fallbackAsset, mapping: null }
      }
    ]
    role.forms[0].defaultModelId = 'local-v2'
    return backend.characters.save(role)
  })

  expect(saved.forms[0].models.map((item) => item.version)).toEqual([
    'v2',
    'v3',
    'v2',
    'v3',
    undefined
  ])

  const fetched = await backend.characters.get('sakiko')
  expect(fetched.forms[0].models.map((item) => item.version)).toEqual([
    'v2',
    'v3',
    'v2',
    'v3',
    undefined
  ])

  const persisted = JSON.parse(await readFile(backend.characters.file, 'utf8'))
  for (const model of persisted.characters.sakiko.forms[0].models) {
    expect(model).not.toHaveProperty('version')
  }
})

test('删除预览在身份变化后失效，保留身份后历史对话可读', async () => {
  const { backend, chatId } = await fixture()
  const role = await backend.characters.get('sakiko')
  const stale = await backend.characters.previewDeletion(role.id)
  await backend.characters.savePersona({
    id: 'player',
    revision: 0,
    source: { kind: 'character', characterId: role.id, formId: role.defaultFormId }
  })
  await expect(
    backend.characters.delete(role.id, role.revision, { stamp: stale.stamp, keepPersonas: true })
  ).rejects.toHaveProperty('problem.code', 'revision_conflict')
  const impact = await backend.characters.previewDeletion(role.id)
  expect(impact.chats.map((chat) => chat.id)).toContain(chatId)
  expect(impact.personas.map((persona) => persona.id)).toEqual(['player'])
  await backend.characters.delete(role.id, role.revision, {
    stamp: impact.stamp,
    keepPersonas: true
  })
  expect((await backend.characters.getPersona('player')).source).toMatchObject({
    kind: 'custom',
    displayName: '祥子'
  })
  expect((await backend.conversations.getSnapshot(chatId)).participantIssue.code).toBe(
    'missing-characters'
  )
})

test('隐藏思考时新回复仍保存推理，重开后可使用原文', async () => {
  const reasoning = { id: 'reason', kind: 'reasoning', text: '核对日期', protocol: {} }
  const { backend, chatId } = await fixture(async (request, observer) => {
    const update = response(request.turnId)
    update.appendParts.unshift(reasoning)
    await observer.onResponse(update)
    return { status: 'completed', usage: null }
  })
  expect(await backend.settings.get('display.showModelThinking')).toBe(true)
  await backend.settings.update({ display: { showModelThinking: false } })
  await backend.conversations.createTurn(
    chatId,
    { text: '你好', attachments: [] },
    { requestId: 'hidden' }
  )
  await until(async () => (await backend.conversations.getSnapshot(chatId)).activity === 'idle')
  const saved = await backend.store.load(chatId)
  expect(saved.chat.turns[0].messages.at(-1).parts[0]).toEqual(reasoning)
  await backend.settings.update({ display: { showModelThinking: true } })
  expect(
    (await backend.conversations.getSnapshot(chatId)).chat.turns[0].messages.at(-1).parts[0]
  ).toEqual(reasoning)
})

test('发送时并行准备权重与 LLM，停止撤回准备和临时首句', async () => {
  const loading = Promise.withResolvers()
  const { backend, chatId } = await fixture(async (request, observer, signal) => {
    observer.onFirstLine(response(request.turnId).appendParts[0].lines[0])
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    return { status: 'cancelled' }
  })
  const preload = vi.fn(() => loading.promise)
  backend.speech.preload = preload
  backend.speech.submit = vi.fn(async () => 'temporary')
  backend.speech.cancel = vi.fn(async () => {})
  backend.speech.releaseTask = vi.fn(async () => {})
  const role = await backend.characters.get('sakiko')
  const asset = async (name, purpose) =>
    (
      await backend.assets.importAsset(
        {
          kind: 'bytes',
          name,
          mediaType: purpose === 'audio' ? 'audio/wav' : 'application/octet-stream',
          bytes: Buffer.from(name)
        },
        'test-source',
        purpose
      )
    ).asset
  role.forms[0].voice = {
    gptWeights: await asset('a.ckpt', 'model'),
    sovitsWeights: await asset('b.pth', 'model'),
    defaultReference: { audio: await asset('c.wav', 'audio'), language: 'ja', text: '参考' },
    emotions: {}
  }
  await backend.characters.save(role)
  const chats = backend.conversations
  await chats.setSpeechOptions(chatId, { enabled: true })
  expect(preload).not.toHaveBeenCalled()
  const turn = await chats.createTurn(
    chatId,
    { text: '你好', attachments: [] },
    { requestId: 'prepare' }
  )
  try {
    await until(() => backend.speech.submit.mock.calls.length > 0)
    expect(preload).toHaveBeenCalledWith(turn, [role.forms[0].voice], expect.any(AbortSignal))
    await chats.stopTurn(chatId, turn)
    await until(() => backend.speech.releaseTask.mock.calls.length > 0)
    expect(preload.mock.calls[0][2].aborted).toBe(true)
    expect(backend.speech.cancel).toHaveBeenCalledWith(['temporary'])
  } finally {
    loading.resolve()
  }
})

test('observeActivity 仅推送首次生成运行态阶段，停止立刻撤回且历史回放不触发', async () => {
  let releaseGeneration
  const { backend, chatId } = await fixture(async (request, observer, signal) => {
    await new Promise((resolve) => {
      releaseGeneration = resolve
      signal.addEventListener('abort', resolve, { once: true })
    })
    if (signal.aborted) return { status: 'cancelled' }
    await observer.onResponse(response(request.turnId))
    return { status: 'completed', usage: null }
  })
  const snapshots = []
  const stopObserving = backend.conversations.observeActivity((snapshot) =>
    snapshots.push(structuredClone(snapshot))
  )
  try {
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0].chats).toEqual({})

    const turnId = await backend.conversations.createTurn(
      chatId,
      { text: '第一轮', attachments: [] },
      { requestId: 'activity-1' }
    )
    await until(() => snapshots.at(-1)?.chats?.[chatId] === 'generation')
    expect(snapshots.at(-1).chats).toEqual({ [chatId]: 'generation' })

    releaseGeneration()
    await until(async () => (await backend.conversations.getSnapshot(chatId)).activity === 'idle')
    expect(snapshots.at(-1).chats).toEqual({})

    // 历史回放读取不应再次触发首次生成活跃状态。
    const countBeforeReplay = snapshots.length
    await backend.conversations.getReplayMaterials(chatId, { kind: 'turn', turnId })
    expect(snapshots).toHaveLength(countBeforeReplay)
    expect(snapshots.at(-1).chats).toEqual({})

    // 停止运行中的轮次应立刻从活跃列表中移除。
    const stoppedTurn = await backend.conversations.createTurn(
      chatId,
      { text: '第二轮', attachments: [] },
      { requestId: 'activity-2' }
    )
    await until(() => snapshots.at(-1)?.chats?.[chatId] === 'generation')
    await backend.conversations.stopTurn(chatId, stoppedTurn)
    await until(() => !(chatId in (snapshots.at(-1)?.chats ?? {})))
    expect(snapshots.at(-1).chats).toEqual({})
  } finally {
    stopObserving()
  }
})
test('历史前提按范围检查，末轮同数量替换后不能沿用旧确认，重试仍返回已受理轮次', async () => {
  const { backend, chatId, agent } = await fixture()
  const api = backend.conversations
  const snap = () => api.getSnapshot(chatId)
  const idle = () => until(async () => !(await snap()).activeTurnId)
  const send = async (text, expected) =>
    api.createTurn(chatId, { text, attachments: [] }, { requestId: text }, expected)
  const start = await snap()
  const first = await send('第一轮', start.history.hash)
  await idle()
  await expect(send('错过推送', start.history.hash)).rejects.toMatchObject({
    problem: { code: 'history_changed', snapshot: { chat: { id: chatId } } }
  })
  expect(await send('第一轮', start.history.hash)).toBe(first)
  const second = await send('第二轮', (await snap()).history.hash)
  await idle()
  const before = await snap()
  const old = before.history.turns.slice(1)
  const replacement = await api.recreateTurn(chatId, second, { requestId: '替换' }, old[0])
  await idle()
  await expect(api.rollback(chatId, first, old)).rejects.toHaveProperty(
    'problem.code',
    'history_changed'
  )
  const latest = await snap()
  expect(latest.chat.turns.at(-1).id).toBe(replacement)
  const msg = latest.chat.turns[1].messages[0]
  await api.editHistory(chatId, {
    kind: 'user',
    turnId: replacement,
    messageId: msg.id,
    previousContent: msg.content,
    content: { text: '手机已修改', attachments: [] }
  })
  await expect(
    api.editAndRecreateTurn(
      chatId,
      replacement,
      { text: '旧草稿', attachments: [] },
      { requestId: '修改' },
      latest.history.turns[1]
    )
  ).rejects.toHaveProperty('problem.code', 'history_changed')
  expect(agent.run).toHaveBeenCalledTimes(3)
  const after = await snap()
  await api.renameChat(chatId, '手机改名')
  await expect(api.deleteChat(chatId, after.chat.revision)).rejects.toHaveProperty(
    'problem.code',
    'revision_conflict'
  )
  await api.rollback(chatId, first, after.history.turns.slice(1))
  expect((await snap()).chat.turns).toHaveLength(1)
})
test('两个旧工具视图可独立关闭不同工具，依赖变化要求重新确认', async () => {
  const { backend, chatId } = await fixture()
  const api = backend.conversations
  const get = async () => (await api.getSnapshot(chatId)).chat.meta.settings.tools.enabled
  const base = await get()
  const off = async (name, expected = base) =>
    api.changeTools(chatId, { names: [name], enabled: false, expected })
  await Promise.all([off('get_weather'), off('ask_user')])
  expect(await get()).not.toContain('get_weather')
  expect(await get()).not.toContain('ask_user')
  await off('create_reminder')
  const noReminder = await get()
  await api.changeTools(chatId, { names: ['create_reminder'], enabled: true, expected: noReminder })
  await expect(off('get_current_datetime', noReminder)).rejects.toHaveProperty(
    'problem.code',
    'tool_conflict'
  )
  expect(await get()).toContain('create_reminder')
  await off('get_current_datetime', await get())
  expect(await get()).not.toContain('create_reminder')
})

test('表单保留其他端的独立改动，情景冲突不能部分保存，旧衣柜不能切换人格', async () => {
  const { backend, chatId } = await fixture()
  const api = backend.conversations
  const current = async () => (await api.getSnapshot(chatId)).chat.meta.settings
  const draft = {
    situation: '排练',
    characters: { sakiko: { speakingStyle: '轻声', interaction: '' } },
    referenceFiles: []
  }
  await api.patchSettings(chatId, { scenario: draft })
  const base = await current()
  await api.patchSettings(chatId, { scenario: { situation: '演出' } })
  await api.patchSettings(
    chatId,
    {
      scenario: { ...draft, characters: { sakiko: { speakingStyle: '慢一点', interaction: '' } } }
    },
    { base }
  )
  const updated = await current()
  expect(updated.scenario.situation).toBe('演出')
  expect(updated.scenario.characters.sakiko.speakingStyle).toBe('慢一点')
  await expect(
    api.patchSettings(
      chatId,
      { scenario: { ...draft, situation: '回家' }, tools: { enabled: [] } },
      { base }
    )
  ).rejects.toHaveProperty('problem.code', 'settings_conflict')
  expect(await current()).toEqual(updated)
  await expect(
    api.patchSettings(
      chatId,
      { characters: { sakiko: { formId: 'old' } } },
      { expectedFormId: 'old' }
    )
  ).rejects.toHaveProperty('problem.code', 'form_changed')
})
test('同句自动合成期间拒绝手动抢占，保留演出完成路径', async () => {
  const { backend, chatId } = await fixture()
  const chats = backend.conversations
  const gate = Promise.withResolvers()
  backend.characters.resolveVoice = async () => ({ voice: {} })
  backend.speech.submit = vi.fn(async () => 'single-task')
  backend.speech.waitForResult = vi.fn(() => gate.promise)
  await chats.setSpeechOptions(chatId, { enabled: true })
  await chats.createTurn(chatId, { text: '开始', attachments: [] }, { requestId: 'auto-audio' })
  try {
    await until(() => backend.speech.waitForResult.mock.calls.length === 1)
    // 合成任务可能已在等待，包含这句台词的快照尚未发布。
    await until(async () => (await chats.getSnapshot(chatId)).presentation.lines.length === 1)
    const { presentation } = await chats.getSnapshot(chatId)
    await expect(chats.regenerateAudio(chatId, presentation.lines[0].line)).rejects.toHaveProperty(
      'problem.code',
      'speech_busy'
    )
    expect(backend.speech.submit).toHaveBeenCalledTimes(1)
  } finally {
    gate.resolve({ status: 'cancelled' })
  }
  await until(async () => !(await chats.getSnapshot(chatId)).activeTurnId)
  expect((await chats.getSnapshot(chatId)).admission.canGenerate).toBe(true)
})
test('回溯后只清理被移除台词的语音任务，保留的语音仍可交付', async () => {
  const { backend, chatId } = await fixture()
  const chats = backend.conversations
  const gates = [Promise.withResolvers(), Promise.withResolvers()]
  backend.characters.resolveVoice = async () => ({ voice: {} })
  let count = 0
  backend.speech.submit = async () => String(count++)
  backend.speech.waitForResult = vi.fn((task) => gates[Number(task)].promise)
  const { asset } = await backend.assets.importAsset(
    { kind: 'bytes', name: 'voice.wav', mediaType: 'audio/wav', bytes: Buffer.from('voice') },
    'test-source',
    'audio'
  )
  for (const text of ['甲', '乙']) {
    await chats.createTurn(chatId, { text, attachments: [] }, { requestId: text })
    await until(async () => !(await chats.getSnapshot(chatId)).activeTurnId)
  }
  const snap = await chats.getSnapshot(chatId)
  const [a, b] = snap.presentation.lines.map((item) => item.line)
  try {
    await chats.regenerateAudio(chatId, a)
    await until(() => count === 1)
    await chats.regenerateAudio(chatId, b)
    await until(() => count === 2)
    await chats.rollback(chatId, a.turnId, snap.history.turns.slice(1))
    expect((await chats.getSnapshot(chatId)).synthesizingLines).toEqual([a.lineId])
  } finally {
    for (const gate of gates.reverse())
      gate.resolve({ status: 'succeeded', audio: { asset, durationMs: 20 } })
  }
  await until(async () => !(await chats.getSnapshot(chatId)).synthesizingLines.length)
  const result = await chats.getSnapshot(chatId)
  expect(chats.locate(result.chat, a).audio.asset.id).toBe(asset.id)
  expect(result.chat.turns).toHaveLength(1)
})
test('两端共享目录，异端重排和删除连接不静默换模型，删除聊天后可取回草稿', async () => {
  const { backend, chatId } = await fixture()
  const server = await startHttpServer(backend)
  const left = createBackendClient({ ...server, WebSocket })
  const right = createBackendClient({ ...server, WebSocket })
  const flow = new HomeFlow(left, { storage: null })
  cleanups.push(
    () => server.close(),
    () => left.close(),
    () => right.close(),
    () => flow.dispose()
  )
  await flow.mount()
  expect(flow.state.problem).toBeNull()
  await expect(right.conversations.deleteChat(chatId)).rejects.toHaveProperty(
    'code',
    'precondition_required'
  )
  await expect(right.conversations.rollback(chatId, null, 1)).rejects.toHaveProperty(
    'code',
    'precondition_required'
  )
  await expect(
    right.conversations.patchSettings(chatId, { tools: { enabled: [] } })
  ).rejects.toHaveProperty('code', 'precondition_required')
  await expect(
    right.conversations.createTurn(
      chatId,
      { text: '不应受理', attachments: [] },
      { requestId: 'http-stale' },
      'stale'
    )
  ).rejects.toMatchObject({
    code: 'history_changed',
    problem: { snapshot: { chat: { id: chatId, turns: [] } } }
  })

  flow.selectChat(flow.state.chats.find((c) => c.id === chatId))
  await until(() => flow.state.snapshot)
  await flow.chooseModel({ connectionId: 'local', modelId: 'test' })
  await until(() => flow.state.snapshot.chat.meta.settings.generation.connectionId === 'local')
  flow.setDraft('仅保存在左侧')
  const [local] = await right.settings.listConnections()
  await right.settings.saveConnection(
    { ...local, id: 'second', name: '另一连接', revision: 0 },
    { kind: 'replace', secret: 'new-secret' }
  )
  await until(() => flow.state.connections.length === 2)
  await right.settings.reorderConnections(['second', 'local'])
  await until(() => flow.state.connections[0]?.id === 'second')
  expect(selectedModel(flow.state).connectionId).toBe('local')
  await right.settings.deleteConnection('local', local.revision)
  await until(() => flow.state.connections.length === 1)
  expect(selectedModel(flow.state)).toBeNull()
  await flow.send()
  expect(flow.state.draft).toBe('仅保存在左侧')
  const snapshot = await right.conversations.getSnapshot(chatId)
  await right.conversations.deleteChat(chatId, snapshot.chat.revision)
  await until(() => flow.state.target.chatId === null)
  expect(flow.state.snapshot).toBeNull()
  expect(flow.state.draft).toBe('')
  expect(flow.state.recoveredDrafts[0].text).toBe('仅保存在左侧')
  flow.restoreDraft(chatId)
  expect(flow.state.draft).toBe('仅保存在左侧')
})

test('删除已成功创建的首轮后，迟到的同一业务请求不能重建聊天', async () => {
  const { backend, agent } = await fixture()
  const api = backend.conversations
  const create = () =>
    api.createChatWithTurn(
      { title: '迟到测试', characterIds: ['sakiko'], mode: 'single-character' },
      { text: '消息', attachments: [] },
      { requestId: 'first-delete' }
    )
  expect(await api.getSubmissionReceipt(null, 'first-delete')).toMatchObject({ status: 'absent' })
  const { chatId } = await create()
  await until(async () => (await api.getSnapshot(chatId)).admission.canGenerate)
  const proof = fingerprint({
    chatOptions: { title: '迟到测试', characterIds: ['sakiko'], mode: 'single-character' },
    submission: { text: '消息', attachments: [] },
    options: { requestId: 'first-delete' }
  })
  expect(await api.getSubmissionReceipt(null, 'first-delete', proof)).toMatchObject({
    status: 'accepted'
  })
  expect(await api.getSubmissionReceipt(null, 'first-delete', 'bad')).toEqual({ status: 'unknown' })
  const snapshot = await api.getSnapshot(chatId)
  expect(await api.getSubmissionReceipt(null, 'first-delete')).toMatchObject({
    status: 'accepted',
    chatId
  })
  expect(await api.getOfflineIndex()).toMatchObject({ complete: true })
  const history = await api.getOfflineHistory(chatId)
  expect(history.rows[0]).toMatchObject({ text: '消息' })
  expect(history.hash).toBe(snapshot.history.hash)
  expect(history).not.toHaveProperty('meta')
  const offline = await api.getOfflineHistory(chatId, { replay: true })
  expect(offline.stage.slots[0].id).toBe('sakiko')
  expect(offline).not.toHaveProperty('downloadInfo')
  const estimate = await api.getOfflineHistory(chatId, { replay: true, includeDownloadInfo: true })
  expect(estimate.downloadInfo).toMatchObject({ objects: {}, sizes: {} })
  expect(estimate.rows).toEqual(offline.rows)
  const refresh = await api.getOfflineHistory(chatId, {
    replay: true,
    rowsVersion: offline.rowsVersion
  })
  expect(refresh.rows).toBeUndefined()
  expect(refresh.replays[0].guides[0]).not.toHaveProperty('text')
  expect(refresh.replays[0].guides[0].lineRef).toEqual(offline.replays[0].guides[0].lineRef)
  expect(offline.replays[0].guides[0].lineRef.lineId).toBe(offline.rows[1].id)
  expect(JSON.stringify(offline)).not.toMatch(/requestFingerprint|runtimeControls|providerOptions/)
  await api.deleteChat(chatId, snapshot.chat.revision)
  expect(await api.getSubmissionReceipt(null, 'first-delete')).toMatchObject({
    status: 'removed',
    chatId
  })
  await expect(create()).rejects.toHaveProperty('problem.code', 'chat_deleted')
  expect((await api.listChats()).some((item) => item.id === chatId)).toBe(false)
  expect(agent.run).toHaveBeenCalledTimes(1)
})

test('回溯后仅保留受理摘要，编辑和重生成不混用业务身份，快照不含回执', async () => {
  const { backend, chatId, agent } = await fixture()
  const api = backend.conversations
  const { asset } = await backend.assets.importAsset(
    { kind: 'bytes', name: 'a.png', mediaType: 'image/png', bytes: Buffer.from('image') },
    'source',
    'attachment'
  )
  const original = {
    text: '已删除的正文',
    attachments: [{ asset, name: 'a.png', mediaType: 'image/png' }]
  }
  const first = await api.createTurn(chatId, original, { requestId: 'first' })
  await until(async () => (await api.getSnapshot(chatId)).admission.canGenerate)
  const edit = (text) =>
    api.editAndRecreateTurn(chatId, first, { text, attachments: [] }, { requestId: 'edit' })
  const second = await edit('编辑后')
  await until(async () => (await api.getSnapshot(chatId)).admission.canGenerate)
  const snapshot = await api.getSnapshot(chatId)
  expect(snapshot.chat.meta.extensions).not.toHaveProperty('acceptedRequests')
  expect(snapshot.chat.turns[0].meta.extensions).not.toHaveProperty('requestFingerprint')
  await api.rollback(chatId, null, snapshot.history.turns)
  const saved = (await backend.store.load(chatId)).chat
  const receipts = saved.meta.extensions.acceptedRequests
  expect(receipts.first).toEqual({
    kind: 'createTurn',
    material: expect.any(String),
    turnId: first
  })
  expect(await api.getSubmissionReceipt(chatId, 'first')).toMatchObject({
    status: 'removed',
    turnId: first
  })
  expect(await api.getSubmissionReceipt(chatId, 'edit')).toMatchObject({
    status: 'removed',
    turnId: second
  })
  expect((await api.getOfflineHistory(chatId)).rows).toEqual([])
  expect(receipts.edit).toEqual({
    kind: 'editAndRecreateTurn',
    material: expect.any(String),
    turnId: second
  })
  expect(JSON.stringify(receipts)).not.toContain(asset.id)
  const owners = (await backend.assets.state()).owners
  expect(owners['chat:' + chatId] ?? []).not.toContain(asset.id)
  expect(await edit('编辑后')).toBe(second)
  await expect(edit('又改了')).rejects.toHaveProperty('problem.code', 'request_conflict')
  await expect(api.recreateTurn(chatId, first, { requestId: 'edit' })).rejects.toHaveProperty(
    'problem.code',
    'request_conflict'
  )
  expect(await api.createTurn(chatId, original, { requestId: 'first' })).toBe(first)
  expect(agent.run).toHaveBeenCalledTimes(2)
})

test('旧版回执精简后仍能按原始提交识别编辑，已复制到工作区的附件不再被回执持有', () => {
  const options = { requestId: 'old' }
  const submission = { text: '原文', attachments: [{ id: 'temporary' }] }
  const old = {
    turnId: 'result',
    material: 'digest',
    replaceId: 'source',
    options,
    input: { content: { text: '原文', attachments: [{ id: 'workspace' }] } },
    submissionFingerprint: fingerprint(submission)
  }
  const chat = {
    meta: { extensions: { acceptedRequests: { old } } },
    turns: [
      { id: 'result', meta: { requestId: 'old', extensions: { requestFingerprint: 'digest' } } }
    ]
  }
  compactReceipts(chat)
  compactReceipts(chat)
  expect(JSON.stringify(chat)).not.toMatch(/原文|workspace|requestFingerprint/)
  const edit = (body) =>
    acceptedTurn(
      chat,
      'old',
      'editAndRecreateTurn',
      replacementMaterial('source', options, fingerprint(body))
    )
  expect(edit(submission)).toBe('result')
  expect(() => edit({ text: '修改' })).toThrow()
  expect(acceptedTurn(chat, 'old', 'recreateTurn', replacementMaterial('source', options))).toBe(
    'result'
  )
})

test('声线和语气随台词进入历史、重配音和归档，仅有情绪的旧配置仍按情绪回退', async () => {
  const { backend, chatId, agent } = await fixture(async (request, observer) => {
    const result = response(request.turnId)
    Object.assign(result.appendParts[0].lines[0], {
      emotion: 'like',
      delivery: 'comforting',
      voiceStyle: 'soft'
    })
    await observer.onResponse(result)
    return { status: 'completed', usage: null }
  })
  const { characters, conversations, speech } = backend
  const role = await characters.get('sakiko')
  const asset = async (name, purpose = 'audio') =>
    (
      await backend.assets.importAsset(
        {
          kind: 'bytes',
          name,
          mediaType: purpose === 'audio' ? 'audio/wav' : 'application/octet-stream',
          bytes: Buffer.from(name)
        },
        'test-source',
        purpose
      )
    ).asset
  const reference = async (text) => ({ audio: await asset(text + '.wav'), text, language: 'ja' })
  const voice = {
    gptWeights: await asset('a.ckpt', 'model'),
    sovitsWeights: await asset('b.pth', 'model'),
    defaultReference: await reference('默认'),
    emotions: { like: await reference('喜欢') },
    deliveries: { comforting: await reference('安抚') },
    voiceStyles: {
      soft: {
        name: '轻柔',
        description: '气氛柔和时使用',
        defaultReference: await reference('轻柔默认'),
        deliveries: { comforting: await reference('轻柔安抚') }
      }
    }
  }
  role.forms[0].voice = voice
  await characters.save(role)
  expect(await characters.resolveVoice({ voice }, 'like', 'comforting')).toMatchObject({
    selected: 'delivery',
    voice: { referenceAudio: voice.deliveries.comforting.audio, referenceText: '安抚' }
  })
  for (const style of ['missing', '__proto__', 'constructor', undefined])
    expect((await characters.resolveVoice({ voice }, 'like', 'comforting', style)).selected).toBe(
      'delivery'
    )
  expect(await characters.resolveVoice({ voice }, 'like', 'upbeat', 'soft')).toMatchObject({
    selected: 'styleDefault',
    voice: { referenceText: '轻柔默认' }
  })
  for (const mode of [undefined, 'quiet', '__proto__'])
    expect((await characters.resolveVoice({ voice }, 'like', mode)).selected).toBe('default')
  expect(
    (
      await characters.resolveVoice(
        { voice: { ...voice, deliveries: {}, voiceStyles: {} } },
        'like'
      )
    ).selected
  ).toBe('emotion')
  expect((await characters.resolveVoice({ voice }, 'fear', 'quiet')).selected).toBe('default')
  await conversations.createTurn(
    chatId,
    { text: 'hi', attachments: [] },
    { requestId: 'with-delivery' }
  )
  await until(async () => !(await conversations.getSnapshot(chatId)).activeTurnId)
  const snap = await conversations.getSnapshot(chatId)
  const ref = snap.presentation.lines[0].line
  const line = conversations.locate(snap.chat, ref)
  expect(line.delivery).toBe('comforting')
  expect(line.voiceStyle).toBe('soft')
  expect(agent.run.mock.calls[0][0].characters[0].voiceStyles).toContainEqual({
    id: 'soft',
    name: '轻柔',
    description: '气氛柔和时使用'
  })
  const archive = await conversations.exportChats([chatId])
  const imported = await conversations.importChats(archive)
  const restored = (await backend.store.load(imported.chatIds[0])).chat
  expect(restored.turns[0].messages.at(-1).parts[0].lines[0]).toMatchObject({
    delivery: 'comforting',
    voiceStyle: 'soft'
  })
  speech.submit = vi.fn(async () => 'retry')
  speech.waitForResult = async () => ({
    status: 'succeeded',
    audio: { asset: voice.defaultReference.audio, durationMs: 25 }
  })
  await backend.settings.update({ speech: { speed: 0.85, v5Speed: 1.05 } })
  await conversations.regenerateAudio(chatId, ref)
  await until(() => speech.submit.mock.calls.length === 1)
  expect(speech.submit.mock.calls[0][0]).toMatchObject({
    speed: 0.85,
    v5Speed: 1.05,
    voice: { referenceText: '轻柔安抚' }
  })
  await until(async () => !(await conversations.getSnapshot(chatId)).synthesizingLines.length)
})

test('旧单人存档逐轮迁移，保留姓名，解除模型引用且再次迁移不改版本', async () => {
  const { backend, chatId, directory } = await fixture()
  const { store, assets, characters } = backend
  const root = path.join(directory, 'former')
  await mkdir(root)
  await writeFile(path.join(root, 'old.model3.json'), '{}')
  const old = await assets.using({}, async (owner) => {
    const { asset } = await assets.importAsset(
      { kind: 'local-directory', path: root, entry: 'old.model3.json' },
      owner,
      'live2d'
    )
    const { chat } = await store.load(chatId)
    chat.turns.push({
      id: 'old-turn',
      meta: {
        replayScene: {
          background: null,
          slots: [{ id: 'sakiko', displayName: '过去的姓名', presentation: { model: asset } }]
        }
      },
      messages: []
    })
    await store.save(chat)
    return asset
  })
  const owner = 'chat:' + chatId
  expect((await assets.state()).owners[owner]).toContain(old.id)
  await store.migrateReplayScenes(characters)
  const { chat } = await store.load(chatId)
  expect(chat.turns[0].meta.replayScene).toEqual({
    version: 2,
    slots: [{ id: 'sakiko', displayName: '过去的姓名' }]
  })
  expect((await assets.state()).owners[owner] ?? []).not.toContain(old.id)
  expect((await assets.state()).assets[old.id]).toBeUndefined()
  await store.migrateReplayScenes(characters)
  expect((await store.load(chatId)).chat.revision).toBe(chat.revision)
})

test('离线预估只读取一次重复媒体并按文件摘要共享模型内容', async () => {
  const file = { digest: 'a'.repeat(64), size: 10 }
  const assets = {
    inspect: async ({ id }) => ({ purpose: id === 'model' ? 'live2d' : 'audio' }),
    read: vi.fn(async () => Buffer.from('audio')),
    modelMetadata: async () => ({ manifest: { version: 1, entry: file, files: { same: file } } })
  }
  const scene = { slots: [{ presentation: { model: { id: 'model' } } }] }
  const { objects, sizes } = await offlineDownloadInfo(
    assets,
    [{ audio: 'test' }, { audio: 'test' }],
    [scene, scene]
  )
  expect(assets.read).toHaveBeenCalledTimes(1)
  expect(objects['model:model']).toEqual([file.digest])
  expect(sizes[objects['file:test'][0]]).toBe(5)
  expect(sizes[file.digest]).toBe(10)
})
