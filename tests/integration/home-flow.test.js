import { expect, test, vi } from 'vitest'
import { HomeFlow, selectedModel } from '../../src/renderer/src/features/home/home-flow.js'
import { historyRows } from '../../src/renderer/src/features/home/history.js'
function fixture() {
  const client = {
    characters: {
      list: async () => [{ id: 'sakiko' }, { id: 'anon' }],
      listPersonas: async () => []
    },
    conversations: {
      listChats: async () => [],
      observe: vi.fn(() => () => {}),
      createChatWithTurn: vi.fn()
    },
    settings: { get: async () => ({}), listConnections: async () => [] }
  }
  const flow = new HomeFlow(client, { storage: null, randomId: () => 'stable-intent' })
  flow.newChat('sakiko')
  return { flow, client }
}
test('丢失首轮响应后重试同一意图，双击不重复发送，清空后的新对话不复用正式聊天', async () => {
  const { flow, client } = fixture()
  const onTurnAccepted = vi.fn()
  flow.setDraft('你好')
  client.conversations.createChatWithTurn
    .mockRejectedValueOnce(Error('连接中断'))
    .mockResolvedValue({ chatId: 'first' })
  await flow.send(onTurnAccepted)
  expect(onTurnAccepted).not.toHaveBeenCalled()
  expect(flow.state.draft).toBe('你好')
  await Promise.all([flow.send(onTurnAccepted), flow.send(onTurnAccepted)])
  expect(client.conversations.createChatWithTurn).toHaveBeenCalledTimes(2)
  expect(client.conversations.createChatWithTurn.mock.calls[0]).toEqual(
    client.conversations.createChatWithTurn.mock.calls[1]
  )
  expect(flow.state.target.chatId).toBe('first')
  expect(onTurnAccepted).toHaveBeenCalledExactlyOnceWith('first')
  expect(flow.state.draft).toBe('')
  flow.newChat('sakiko')
  expect(flow.input().chatId).toBeUndefined()
})

test('新对话关闭语音优先于角色默认值，并随首轮写入当前对话', async () => {
  const { flow, client } = fixture()
  expect(flow.replyVoiceEnabled(true)).toBe(true)
  await flow.setReplyVoice(false)
  expect(flow.replyVoiceEnabled(true)).toBe(false)
  flow.newChat('anon')
  expect(flow.replyVoiceEnabled(true)).toBe(true)
  flow.newChat('sakiko')
  flow.setDraft('你好')
  client.conversations.createChatWithTurn
    .mockRejectedValueOnce(Error('连接中断'))
    .mockResolvedValue({ chatId: 'first' })
  await flow.send()
  await flow.send()
  const [first, retry] = client.conversations.createChatWithTurn.mock.calls
  expect(first).toEqual(retry)
  expect(first[0].settings.speech).toEqual({ enabled: false })
  flow.newChat('sakiko')
  expect(flow.replyVoiceEnabled(true)).toBe(true)
})

test('新对话临时服装随首轮提交，重开时恢复默认，正式对话只更新当前人格的覆盖', async () => {
  const { flow, client } = fixture()
  const outfit = { id: 'stage', name: '演出服', presentation: { model: { id: 'asset' } } }
  await flow.chooseOutfit('form', outfit, 'default')
  expect(flow.state.draftOutfit).toEqual({ formId: 'form', model: outfit })
  flow.newChat('sakiko')
  expect(flow.state.draftOutfit).toBeNull()

  await flow.chooseOutfit('form', outfit, 'default')
  flow.setDraft('使用当前服装')
  client.conversations.createChatWithTurn
    .mockRejectedValueOnce(Error('连接中断'))
    .mockResolvedValue({ chatId: 'first' })
  await flow.send()
  await flow.send()
  const [first, retry] = client.conversations.createChatWithTurn.mock.calls
  expect(first).toEqual(retry)
  expect(first[0].settings.characters).toEqual({
    sakiko: { formId: 'form', modelOverrides: { form: 'stage' } }
  })
  expect(flow.state.draftOutfit).toBeNull()

  client.conversations.patchSettings = vi.fn()
  await flow.chooseOutfit('form', { id: 'default' }, 'default')
  expect(client.conversations.patchSettings).toHaveBeenCalledWith('first', {
    characters: { sakiko: { formId: 'form', modelOverrides: { form: 'default' } } }
  })
  flow.newChat('sakiko')
  expect(flow.state.draftOutfit).toBeNull()
})
test('首轮可以直接选择无模型的人格，草稿保留其他人格试穿过的服装', async () => {
  const { flow, client } = fixture()
  await flow.chooseOutfit('black', { id: 'costume' }, 'sakiko')
  await flow.chooseForm('white')
  expect(flow.state.draftOutfit).toEqual({ formId: 'white', model: null })
  await flow.chooseForm('black')
  expect(flow.state.draftOutfit.model.id).toBe('costume')
  await flow.chooseForm('white')
  flow.setDraft('开始')
  client.conversations.createChatWithTurn.mockResolvedValue({ chatId: 'white-chat' })
  await flow.send()
  const [options] = client.conversations.createChatWithTurn.mock.calls[0]
  expect(options.settings.characters.sakiko).toEqual({
    formId: 'white',
    modelOverrides: { black: 'costume' }
  })
})

test('每个角色草稿保留选择，删除身份只清选择，首发重试固定身份', async () => {
  const { flow, client } = fixture()
  client.characters.listPersonas = async () => [{ id: 'me' }]
  await flow.refreshPersonas()
  flow.choosePersona('me')
  flow.setDraft('在这里等我')
  flow.newChat('anon')
  expect(flow.input().userPersonaId).toBeUndefined()
  flow.choosePersona('deleted')
  flow.setDraft('另一份草稿')
  await flow.refreshPersonas()
  expect(flow.input().userPersonaId).toBeNull()
  expect(flow.state.draft).toBe('另一份草稿')
  flow.newChat('sakiko')
  expect(flow.input().userPersonaId).toBe('me')
  client.conversations.createChatWithTurn
    .mockRejectedValueOnce(Error('中断'))
    .mockResolvedValue({ chatId: 'first' })
  await flow.send()
  await flow.send()
  const [first, retry] = client.conversations.createChatWithTurn.mock.calls
  expect(retry).toEqual(first)
  expect(first[0].userPersonaId).toBe('me')
  flow.choosePersona('other')
  expect(flow.input().userPersonaId).toBeUndefined()
  flow.newChat('sakiko')
  expect(flow.input().userPersonaId).toBeUndefined()
})

test('切换角色和继续编辑时，迟到受理只交接原草稿，不覆盖当前输入', async () => {
  const { flow, client } = fixture()
  let finish
  client.conversations.createChatWithTurn.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  flow.setDraft('发给祥子')
  const sending = flow.send()
  flow.setDraft('下一句话')
  flow.newChat('anon')
  flow.setDraft('发给爱音')
  finish({ chatId: 'sakiko-chat' })
  await sending
  expect(flow.state.target.characterId).toBe('anon')
  expect(flow.state.draft).toBe('发给爱音')
  flow.selectChat({ id: 'sakiko-chat', characterIds: ['sakiko'], mode: 'single-character' })
  expect(flow.state.target.chatId).toBe('sakiko-chat')
  expect(flow.state.draft).toBe('下一句话')
})
test('存档投影使用正式 kind 字段，工具和失败不混入角色台词', () => {
  const rows = historyRows({
    chat: {
      turns: [
        {
          id: 't',
          messages: [
            { id: 'u', kind: 'user', source: { kind: 'manual' }, content: { text: '你好' } },
            {
              id: 'a',
              kind: 'assistant',
              parts: [
                { kind: 'dialogue', lines: [{ id: 'line', speakerId: 'sakiko', text: '欢迎' }] },
                { kind: 'tool-call', name: 'weather', callId: 'weather-call', arguments: {} }
              ]
            },
            {
              id: 'tool',
              kind: 'tool-result',
              assistantMessageId: 'a',
              callId: 'weather-call',
              outcome: { status: 'failed', problem: { message: '无法连接' } }
            }
          ],
          problem: { message: '生成失败' }
        }
      ]
    }
  })
  expect(rows.map((row) => row.kind)).toEqual(['user', 'assistant', 'tools', 'system'])
  expect(rows.map((row) => row.text)).toContain('欢迎')
  expect(rows[2].tools).toHaveLength(1)
  expect(rows[2].tools[0].outcome.problem.message).toBe('无法连接')
})

test('开发模式清理后重新挂载恢复交互，迟到的首次挂载不重复订阅', async () => {
  const { flow, client } = fixture()
  let releaseFirst
  client.characters.list = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirst = resolve
        })
    )
    .mockResolvedValue([{ id: 'sakiko' }, { id: 'anon' }])
  client.settings.observe = vi.fn(() => vi.fn())
  client.notices = { observe: vi.fn(() => vi.fn()) }
  client.observe = vi.fn(() => vi.fn())
  const first = flow.mount()
  flow.dispose()
  await flow.mount()
  expect(flow.state.loading).toBe(false)
  flow.newChat('anon')
  flow.setDraft('开发模式仍可输入')
  expect(flow.state.target.characterId).toBe('anon')
  expect(flow.state.draft).toBe('开发模式仍可输入')
  releaseFirst([{ id: 'stale' }])
  await first
  expect(flow.state.target.characterId).toBe('anon')
  expect(flow.state.characters.map((role) => role.id)).toEqual(['sakiko', 'anon'])
  expect(client.settings.observe).toHaveBeenCalledTimes(1)
  expect(client.notices.observe).toHaveBeenCalledTimes(1)
  flow.dispose()
})

test('配置连接后未显式选择模型时默认选中第一个可用模型，并在发送时写入新对话', async () => {
  const { flow, client } = fixture()
  client.settings.listConnections = async () => [
    { id: 'empty', name: '空连接', models: [] },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }]
    }
  ]
  client.settings.observe = vi.fn(() => vi.fn())
  client.notices = { observe: vi.fn(() => vi.fn()) }
  client.observe = vi.fn(() => vi.fn())
  client.conversations.createChatWithTurn.mockResolvedValue({ chatId: 'auto-model-chat' })

  await flow.mount()
  expect(selectedModel(flow.state)).toEqual({
    connectionId: 'deepseek',
    modelId: 'deepseek-chat'
  })

  flow.setDraft('使用默认模型发送')
  await flow.send()
  expect(client.conversations.createChatWithTurn).toHaveBeenCalledWith(
    {
      title: '使用默认模型发送',
      characterIds: ['sakiko'],
      mode: 'single-character',
      settings: { generation: { connectionId: 'deepseek', modelId: 'deepseek-chat' } }
    },
    { text: '使用默认模型发送', attachments: [] },
    expect.objectContaining({ requestId: 'stable-intent' })
  )
  flow.dispose()
})

test('在对话与小剧场页签之间切换时恢复各页签上次选中的对话', async () => {
  const { flow, client } = fixture()
  const chats = [
    { id: 'chat-sakiko', characterIds: ['sakiko'], mode: 'single-character' },
    { id: 'chat-theatre', characterIds: ['sakiko', 'anon'], mode: 'scripted-dialogue' }
  ]
  client.conversations.listChats = async () => chats
  client.settings.observe = vi.fn(() => vi.fn())
  client.notices = { observe: vi.fn(() => vi.fn()) }
  client.observe = vi.fn(() => vi.fn())

  await flow.mount()
  flow.selectChat(chats[0])
  expect(flow.state.target).toEqual({
    characterId: 'sakiko',
    chatId: 'chat-sakiko',
    tab: 'single-character'
  })

  flow.setTab('scripted-dialogue')
  expect(flow.state.target).toEqual({
    characterId: 'sakiko',
    chatId: null,
    tab: 'scripted-dialogue'
  })

  flow.setTab('single-character')
  expect(flow.state.target).toEqual({
    characterId: 'sakiko',
    chatId: 'chat-sakiko',
    tab: 'single-character'
  })

  flow.setTab('scripted-dialogue')
  flow.selectChat(chats[1])
  flow.setTab('single-character')
  expect(flow.state.target.chatId).toBe('chat-sakiko')
  flow.setTab('scripted-dialogue')
  expect(flow.state.target.chatId).toBe('chat-theatre')
  flow.dispose()
})

test('HomeFlow 订阅全局活跃对话并在发送受理期间跟踪 pending 角色与对话', async () => {
  const { flow, client } = fixture()
  let emitActivity
  let finishCreate
  let finishTurn
  client.conversations.observeActivity = vi.fn((listener) => {
    emitActivity = listener
    listener({ runtimeId: 'r1', revision: 0, chats: {} })
    return vi.fn()
  })
  client.conversations.createChatWithTurn.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishCreate = resolve
      })
  )
  client.conversations.createTurn = vi.fn(
    () =>
      new Promise((resolve) => {
        finishTurn = resolve
      })
  )
  client.settings.observe = vi.fn(() => vi.fn())
  client.notices = { observe: vi.fn(() => vi.fn()) }
  client.observe = vi.fn(() => vi.fn())

  await flow.mount()
  expect(client.conversations.observeActivity).toHaveBeenCalledTimes(1)
  expect(flow.state.activeChats).toEqual({})

  emitActivity({ runtimeId: 'r1', revision: 1, chats: { 'bg-chat': 'speech' } })
  expect(flow.state.activeChats).toEqual({ 'bg-chat': 'speech' })

  flow.setDraft('首轮消息')
  const firstSend = flow.send()
  expect(flow.state.pendingCharacterIds).toEqual(['sakiko'])
  finishCreate({ chatId: 'chat-1' })
  await firstSend
  expect(flow.state.pendingCharacterIds).toEqual([])

  flow.setDraft('二轮消息')
  const secondSend = flow.send()
  expect(flow.state.pendingChatIds).toEqual(['chat-1'])
  finishTurn('turn-2')
  await secondSend
  expect(flow.state.pendingChatIds).toEqual([])
  flow.dispose()
})
test('跨端删除选择相邻同角色对话，保留两个输入框的文字和附件，迟到刷新不抢导航', async () => {
  const { flow, client } = fixture()
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({
    id,
    title: id,
    mode: 'single-character',
    characterIds: ['sakiko']
  }))
  flow.update({ chats: [a, b, c] })
  flow.selectChat(c)
  flow.setDraft('已有内容')
  flow.selectChat(b)
  flow.setDraft('还没发')
  flow.input().attachments.attachExisting({ asset: { id: 'file' }, name: '附件' })
  client.conversations.listChats = async () => [a, c]
  await flow.applyDeletedChats(['b'])
  expect(flow.state.target.chatId).toBe('c')
  expect(flow.state.draft).toBe('已有内容')
  expect(flow.state.recoveredDrafts).toHaveLength(1)
  flow.restoreDraft(flow.state.recoveredDrafts[0].id)
  expect(flow.state.draft).toBe('已有内容\n还没发')
  expect(flow.input().attachments.items[0].name).toBe('附件')
  expect(flow.state.recoveredDrafts).toHaveLength(0)
  const delayed = Promise.withResolvers()
  client.conversations.listChats = () => delayed.promise
  const refresh = flow.refreshChats()
  flow.selectChat(a)
  delayed.resolve([a])
  await refresh
  expect(flow.state.target.chatId).toBe('a')
})
test('语速保存响应迟于另一端推送时保留最新值，停顿失败也不回滚快照', async () => {
  const { flow, client } = fixture()
  const gate = Promise.withResolvers()
  client.settings.update = vi
    .fn()
    .mockReturnValueOnce(gate.promise)
    .mockRejectedValueOnce(new Error('失败'))
  const request = flow.saveSpeechSetting('speed', 1.2)
  const latest = { revision: 12, speech: { speed: 1.4, sentencePauseMs: 300 } }
  flow.acceptSettings(latest)
  gate.resolve({ revision: 11, speech: { speed: 1.2 } })
  await request
  await expect(flow.saveSpeechSetting('sentencePauseMs', 400)).rejects.toThrow()
  expect(flow.state.settings).toEqual(latest)
  expect(client.settings.update).toHaveBeenLastCalledWith({ speech: { sentencePauseMs: 400 } })
})
test('发送取点击时的历史，冲突后带回快照且保留草稿，迟到推送不倒退', async () => {
  const { flow, client } = fixture()
  flow.selectChat({ id: 'c', mode: 'single-character', characterIds: ['sakiko'] })
  const snap = (revision) => ({
    revision,
    runtimeId: 'r',
    history: { hash: 'h' + revision },
    chat: { id: 'c', meta: { settings: { generation: {} } } }
  })
  flow.acceptSnapshot(snap(1))
  flow.setDraft('继续')
  const pending = Promise.withResolvers()
  flow.input().savingPreferences = pending.promise
  client.conversations.createTurn = vi.fn().mockRejectedValue({
    code: 'history_changed',
    problem: { snapshot: snap(3) },
    message: '未发送'
  })
  const sending = flow.send()
  flow.acceptSnapshot(snap(2))
  pending.resolve()
  await sending
  flow.acceptSnapshot(snap(2), true)
  expect(client.conversations.createTurn.mock.calls[0][3]).toBe('h1')
  expect(flow.state.snapshot.revision).toBe(3)
  expect(flow.state.draft).toBe('继续')
  expect(flow.input().intent).toBeNull()
})
test('回溯关闭编辑器时可取回改过的文字，不能把文字套给新轮次', () => {
  const { flow } = fixture()
  const chat = {
    id: 'a',
    mode: 'single-character',
    characterIds: ['sakiko'],
    title: '排练',
    turns: [{ id: 'old' }]
  }
  flow.selectChat(chat)
  flow.acceptSnapshot({ chat, revision: 1 })
  flow.setDraft('输入框')
  const stop = flow.trackEdit(chat.id, 'old', '编辑了一半')
  flow.acceptSnapshot({ chat: { ...chat, turns: [{ id: 'new' }] }, revision: 2 })
  stop()
  expect(flow.state.draft).toBe('输入框')
  expect(flow.state.recoveredDrafts).toHaveLength(1)
  flow.restoreDraft(flow.state.recoveredDrafts[0].id)
  expect(flow.state.draft).toBe('输入框\n编辑了一半')
})
test('连接查询乱序返回时只使用最后一次的目录和内置连接状态', async () => {
  const { flow, client } = fixture()
  const delayed = Promise.withResolvers()
  client.settings.listConnections = vi
    .fn()
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue([])
  client.settings.connectionAvailability = vi
    .fn()
    .mockResolvedValueOnce({ builtin: false })
    .mockResolvedValue({ builtin: true })
  const first = flow.refreshConnections()
  await flow.refreshConnections()
  delayed.resolve([{ id: 'old' }])
  await first
  expect(flow.state.connections).toEqual([])
  expect(flow.state.builtinConnection).toBe(true)
})

test('刷新只恢复分对话的文字，首轮受理时新输入移入正式聊天，删除后不再恢复', async () => {
  const { client } = fixture()
  const values = new Map()
  const draftStorage = {
    getItem: (key) => values.get(key),
    setItem: (key, text) => values.set(key, text),
    removeItem: (key) => values.delete(key)
  }
  const open = () => new HomeFlow(client, { storage: null, draftStorage })
  const first = open()
  first.newChat('anon')
  first.setDraft('另一个角色')
  first.newChat('sakiko')
  first.setDraft('正要发送')
  const gate = Promise.withResolvers()
  client.conversations.createChatWithTurn.mockReturnValue(gate.promise)
  const sending = first.send()
  first.setDraft('等待时写下的')
  gate.resolve({ chatId: 'first' })
  await sending
  first.dispose()
  const next = open()
  next.newChat('sakiko')
  expect(next.input().text).toBe('')
  next.newChat('anon')
  expect(next.input().text).toBe('另一个角色')
  const target = { chatId: 'first', characterId: 'sakiko', tab: 'single-character' }
  next.select(target)
  expect(next.input()).toMatchObject({ text: '等待时写下的', intent: null, pending: false })
  expect(next.input().attachments.items).toEqual([])
  next.forgetChats(['first'])
  expect(open().input(target).text).toBe('')
  expect(client.conversations.createChatWithTurn).toHaveBeenCalledTimes(1)
})

test('订阅失败只提示当前聊天，不把暂时无法读取的目录当作已删除', async () => {
  const { client, flow } = fixture()
  const select = (chatId) => flow.select({ chatId, characterId: 'sakiko', tab: 'single-character' })
  select('old')
  const old = client.conversations.observe.mock.lastCall[2]
  select('current')
  const current = client.conversations.observe.mock.lastCall[2]
  client.conversations.listChats = vi.fn(async () => {
    throw Error('目录暂不可用')
  })
  old.onProblem({ code: 'chat_unavailable', message: '旧页面' })
  expect(client.conversations.listChats).not.toHaveBeenCalled()
  current.onProblem({ code: 'chat_unavailable', message: '重新检查对话' })
  await Promise.resolve()
  expect(client.conversations.listChats).toHaveBeenCalledTimes(1)
  expect(flow.state.target.chatId).toBe('current')
  expect(flow.state.problem).toBe('重新检查对话')
})

test('新对话保留自己的角色和草稿，重开后仍能返回另一页签，已删除会话不会复活', async () => {
  const { client } = fixture()
  const data = new Map()
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) }
  const theatre = { id: 'theatre', characterIds: ['sakiko', 'anon'], mode: 'scripted-dialogue' }
  client.conversations.listChats = async () => [theatre]
  client.settings.observe = vi.fn(() => vi.fn())
  client.notices = { observe: vi.fn(() => vi.fn()) }
  client.observe = vi.fn(() => vi.fn())
  const flow = new HomeFlow(client, { storage })
  await flow.mount()
  flow.newChat('anon')
  flow.setDraft('保留爱音的草稿')
  flow.selectChat(theatre)
  flow.setTab('single-character')
  expect(flow.state.target).toEqual({ tab: 'single-character', characterId: 'anon', chatId: null })
  expect(flow.state.draft).toBe('保留爱音的草稿')
  flow.dispose()
  const reopened = new HomeFlow(client, { storage })
  await reopened.mount()
  expect(reopened.state.target.characterId).toBe('anon')
  reopened.setTab('scripted-dialogue')
  expect(reopened.state.target.chatId).toBe('theatre')
  reopened.setTab('single-character')
  reopened.forgetChats(['theatre'])
  reopened.setTab('scripted-dialogue')
  expect(reopened.state.target.chatId).toBeNull()
  reopened.dispose()
})

test('首轮受理时已切到剧场，更新原页签且不抢走当前选择', async () => {
  const { flow, client } = fixture()
  const saved = Promise.withResolvers()
  client.conversations.createChatWithTurn.mockReturnValue(saved.promise)
  client.conversations.listChats = async () => [
    { id: 'accepted', characterIds: ['sakiko'], mode: 'single-character' }
  ]
  flow.setDraft('回头见')
  const sending = flow.send()
  flow.setTab('scripted-dialogue')
  saved.resolve({ chatId: 'accepted' })
  await sending
  expect(flow.state.target.tab).toBe('scripted-dialogue')
  flow.setTab('single-character')
  expect(flow.state.target.chatId).toBe('accepted')
})
