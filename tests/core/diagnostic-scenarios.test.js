import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { comparePromptPrefix } from '../../src/backend/diagnostics/prefix.js'

async function withBackend(operation) {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-diagnostics-suite-'))
  let backend
  try {
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      cacheRoot: join(directory, 'cache'),
      resourceLibraryRoot: join(directory, 'library'),
      builtinDirectory: fileURLToPath(
        new URL('../../resources/builtin-characters', import.meta.url)
      ),
      scanReminders: false,
      fetch: async () => {
        throw new Error('诊断夹具不得访问外网')
      }
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    await backend.settings.update({ diagnostics: { enabled: true } })
    await operation(backend)
  } finally {
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
}

function outcomes(snapshot) {
  const messages = snapshot.chat.turns.at(-1).messages
  const tools = messages
    .flatMap((message) => message.parts ?? [])
    .filter((part) => part.kind === 'tool-call')
  return tools.map((call) => ({
    name: call.toolName,
    outcome: messages.find(
      (message) => message.kind === 'tool-result' && message.callId === call.callId
    )?.outcome
  }))
}

async function send(backend, chatId, options = {}) {
  const turnId = await backend.conversations.createTurn(
    chatId,
    {
      text: '运行本地诊断夹具',
      attachments: []
    },
    { requestId: randomUUID(), ...options }
  )
  await (
    await backend.conversations.state(chatId)
  ).active?.done
  const snapshot = await backend.conversations.getSnapshot(chatId)
  return { snapshot, execution: snapshot.executions.find((item) => item.turnId === turnId) }
}

test('离线剧本通过真实协议与工具闭环覆盖文件、天气、网页、禁用工具和 HTTP 故障', async () => {
  await withBackend(async (backend) => {
    const server = await backend.diagnostics.startFakeServer()
    for (const [scenario, names] of [
      [
        'file_roundtrip',
        ['list_directory', 'read_file_content', 'grep_search_in_file', 'export_document']
      ],
      ['system_info', ['get_current_datetime', 'get_system_hardware_status', 'get_weather']],
      ['web_lookup', ['web_search', 'read_url', 'read_url']],
      ['disabled_tool', ['export_document']],
      ['live2d_chain', ['fetch_all_live2d_models', 'change_character_live2d']],
      ['reminder', ['get_current_datetime', 'create_reminder']],
      ['http_error', []],
      ['cache_sim', ['get_current_datetime', 'get_current_datetime']],
      ['responses', ['get_current_datetime']]
    ]) {
      const { chatId } = await backend.diagnostics.createDiagnosticChat('sakiko')
      await backend.conversations.patchSettings(chatId, {
        generation: {
          connectionId: server.connectionId,
          modelId: scenario === 'responses' ? server.responsesModelId : server.modelId
        }
      })
      await backend.diagnostics.setPendingFakeScenario(chatId, scenario)
      const { snapshot, execution } = await send(backend, chatId)
      const calls = outcomes(snapshot)
      expect(execution.problem, scenario).toBe(null)
      expect(
        calls.map((item) => item.name),
        scenario
      ).toEqual(names)
      if (scenario === 'disabled_tool') {
        expect(calls[0].outcome.problem.code).toBe('tool_disabled')
        expect(await backend.conversations.listWorkspaceFiles(chatId)).toHaveLength(0)
      } else
        expect(
          calls.every(({ outcome }) => outcome?.status === 'succeeded'),
          scenario
        ).toBe(true)
      const { runs } = await backend.diagnostics.listChatRuns(chatId)
      if (scenario === 'http_error') expect(runs[0].steps[0].attempts).toBe(2)
      if (scenario === 'cache_sim')
        expect(runs[0].steps.map((step) => step.cacheHitRate)).toEqual([null, 0, 0.6])
      if (scenario === 'responses') expect(runs[0].protocol).toBe('responses')
    }
  })
}, 65000)

test('异步诊断续答沿用原剧本，下一次显式发送仍可消费另一个剧本', async () => {
  await withBackend(async (backend) => {
    const { connectionId, modelId } = await backend.diagnostics.startFakeServer()
    const { chatId } = await backend.diagnostics.createDiagnosticChat('sakiko')
    await backend.conversations.patchSettings(chatId, { generation: { connectionId, modelId } })
    await backend.diagnostics.setPendingFakeScenario(chatId, 'ask_user')
    await send(backend, chatId)
    const {
      pending: [question]
    } = await backend.interactions.list()
    expect(question?.payload?.choices).toEqual(['先排练', '先休息'])
    await backend.diagnostics.setPendingFakeScenario(chatId, 'start_lottery')
    await backend.interactions.complete({
      requestId: question.requestId,
      status: 'succeeded',
      value: { kind: 'skipped' }
    })
    await expect
      .poll(async () => (await backend.conversations.getSnapshot(chatId)).chat.turns.length)
      .toBe(2)
    await (
      await backend.conversations.state(chatId)
    ).active?.done
    const pending = (await backend.diagnostics.getState()).fakeServer.pendingScenarios
    expect(pending[chatId].scenarioId).toBe('start_lottery')
    await send(backend, chatId)
    const [card] = await backend.conversations.listLotteries(chatId)
    expect(card.options).toEqual(['新曲', '旧曲'])
    const first = await backend.conversations.drawLottery(chatId, card.id, true)
    const again = await backend.conversations.drawLottery(chatId, card.id, true)
    expect(again.result).toEqual(first.result)
    await expect
      .poll(async () => (await backend.conversations.getSnapshot(chatId)).chat.turns.length)
      .toBe(4)
  })
}, 20000)

test('新建时绑定持续剧本，一次性覆盖后恢复，停止服务时清除配置', async () => {
  await withBackend(async (backend) => {
    const { chatId } = await backend.diagnostics.createDiagnosticChat('sakiko', {
      scenarioId: 'responses'
    })
    const started = (await backend.diagnostics.getState()).fakeServer
    expect(started.running).toBe(true)
    expect(await backend.conversations.getSnapshot(chatId)).toMatchObject({
      diagnosticConnection: {
        connectionId: started.connectionId,
        modelId: started.responsesModelId
      },
      diagnosticScenarioId: 'responses'
    })
    async function run(protocol, toolNames) {
      const { snapshot, execution } = await send(backend, chatId)
      expect(execution.problem).toBe(null)
      expect(outcomes(snapshot).map((item) => item.name)).toEqual(toolNames)
      const { runs } = await backend.diagnostics.listChatRuns(chatId)
      expect(runs.at(-1).protocol).toBe(protocol)
    }

    await run('responses', ['get_current_datetime'])
    await backend.diagnostics.setFakeScenario(chatId, 'cache_sim')
    await run('chat-completions', ['get_current_datetime', 'get_current_datetime'])
    await backend.diagnostics.setPendingFakeScenario(chatId, 'responses')
    await run('responses', ['get_current_datetime'])
    await run('chat-completions', ['get_current_datetime', 'get_current_datetime'])
    const running = (await backend.diagnostics.getState()).fakeServer
    expect(running.pendingScenarios).toEqual({})
    expect(running.chatScenarios[chatId].scenarioId).toBe('cache_sim')
    expect((await backend.store.load(chatId)).chat.meta.settings.generation).not.toHaveProperty(
      'modelId'
    )

    const stopped = await backend.diagnostics.stopFakeServer()
    expect(stopped.chatScenarios).toEqual({})
    await expect(send(backend, chatId)).rejects.toMatchObject({
      problem: { code: 'fake_connection_expired' }
    })
  })
}, 20000)

test('Fake SSE 可中止，工具循环上限报告明确错误', async () => {
  await withBackend(async (backend) => {
    const { connectionId, modelId } = await backend.diagnostics.startFakeServer()
    const { chatId } = await backend.diagnostics.createDiagnosticChat('sakiko')
    await backend.conversations.patchSettings(chatId, { generation: { connectionId, modelId } })
    await backend.diagnostics.setPendingFakeScenario(chatId, 'max_steps')
    const { execution } = await send(backend, chatId, { generation: { limits: { maxSteps: 2 } } })
    expect(execution.problem.code).toBe('step_limit')

    await backend.diagnostics.setChatCapture(chatId, true)
    await backend.diagnostics.setPendingFakeScenario(chatId, 'slow_stream')
    const turnId = await backend.conversations.createTurn(
      chatId,
      { text: '中止流', attachments: [] },
      { requestId: randomUUID() }
    )
    const state = await backend.conversations.state(chatId)
    await expect
      .poll(async () => ({
        requests: backend.conversations.diagnostics.fakeServer.inFlight.size,
        problem: (await backend.conversations.getSnapshot(chatId)).executions.find(
          (item) => item.turnId === turnId
        )?.problem
      }))
      .toEqual({ requests: 1, problem: null })
    await pause(100)
    await backend.conversations.stopTurn(chatId, turnId)
    await state.active?.done
    await expect
      .poll(async () => (await backend.diagnostics.listChatRuns(chatId)).runs.at(-1)?.status)
      .toBe('cancelled')

    await backend.diagnostics.setPendingFakeScenario(chatId, 'slow_stream')
    const completed = await send(backend, chatId)
    expect(completed.execution.problem).toBe(null)
    const { runs } = await backend.diagnostics.listChatRuns(chatId)
    expect(runs.at(-1).steps[0].cacheHitRate).toBe(0.6)

    await backend.diagnostics.setPendingFakeScenario(chatId, 'slow_stream', {
      interruptStream: true
    })
    const interrupted = await send(backend, chatId)
    expect(interrupted.execution.problem).toBeTruthy()
    expect(
      interrupted.snapshot.chat.turns.at(-1).messages.flatMap((message) => message.parts ?? [])
    ).not.toContainEqual(expect.objectContaining({ kind: 'dialogue' }))

    await backend.diagnostics.setPendingFakeScenario(chatId, 'cache_sim', {
      compressionThresholdTokens: 1
    })
    await send(backend, chatId)
    const compressed = (await backend.diagnostics.listChatRuns(chatId)).runs.at(-1)
    expect(compressed.events).toContain('history_compressed')
    expect(compressed.steps[0].phase).toBe('summary')

    await backend.diagnostics.setPendingFakeScenario(chatId, 'cache_sim')
    await backend.conversations.compressHistory(chatId)
    const manual = (await backend.diagnostics.listChatRuns(chatId)).runs.at(-1)
    expect(manual).toMatchObject({ kind: 'manual-summary', steps: [{ phase: 'summary' }] })
    expect(
      (await backend.diagnostics.getState()).fakeServer.pendingScenarios[chatId].scenarioId
    ).toBe('cache_sim')
  })
}, 30000)

test('真实模型剧本准备字节夹具、建议工具和后续开关，沿用明确选择的连接', async () => {
  await withBackend(async (backend) => {
    const model = { connectionId: 'test', modelId: 'self-hosted' }
    await backend.settings.saveConnection(
      {
        id: model.connectionId,
        revision: 0,
        name: '测试端点',
        provider: 'openai-compatible',
        protocol: 'chat-completions',
        baseUrl: 'http://127.0.0.1:1/v1',
        attachmentTransport: 'inline',
        models: [{ id: model.modelId, declared: {}, overrides: {} }]
      },
      { kind: 'replace', secret: 'test' }
    )
    await backend.settings.update({ generation: model })
    const fakeOnly = await backend.diagnostics.createDiagnosticChat('sakiko')
    await expect(send(backend, fakeOnly.chatId)).rejects.toMatchObject({
      problem: { code: 'diagnostic_connection_required' }
    })
    const { chatId } = await backend.diagnostics.createScenarioChat({
      characterId: 'sakiko',
      scenarioId: 'file-encoding',
      model
    })
    await backend.diagnostics.prepareScenario(chatId, 'file-encoding')
    const files = await backend.conversations.listWorkspaceFiles(chatId)
    expect(files).toHaveLength(1)
    const bytes = await readFile(await backend.assets.localPath(files[0].asset))
    const decoded = new TextDecoder('gbk').decode(bytes)
    expect(decoded.startsWith('排练记录：\n')).toBe(true)
    expect(decoded.endsWith('地点：音乐室\n')).toBe(true)
    expect(decoded.trim().split('\n').length).toBeGreaterThan(200)
    const summary = (await backend.conversations.listChats()).find((item) => item.id === chatId)
    expect(summary).toMatchObject({ showTitle: true, diagnostic: false })
    const { chat } = await backend.conversations.getSnapshot(chatId)
    expect(chat.meta.settings.generation).toMatchObject(model)
    await backend.diagnostics.prepareScenario(chatId, 'cache-health', 2)
    expect(
      (await backend.conversations.getSnapshot(chatId)).chat.meta.settings.tools.enabled
    ).not.toContain('get_system_hardware_status')
  })
}, 15000)

test('前缀比较定位最早的结构变化，并标记缺失或截断块', () => {
  const make = (messages, toolDeclarations = []) => ({
    prompt: { system: '系统', toolDeclarations, messages }
  })
  expect(comparePromptPrefix(make(['前缀旧']), make(['前缀新']))).toMatchObject({
    kind: 'changed',
    section: 'messages',
    index: 0,
    offset: 2
  })
  expect(comparePromptPrefix(make([], ['工具一']), make([], ['工具二']))).toMatchObject({
    kind: 'changed',
    section: 'tools'
  })
  expect(comparePromptPrefix(make(['内容 [已裁剪]']), make(['内容新的']))).toMatchObject({
    kind: 'unavailable',
    section: 'messages',
    index: 0
  })
  expect(comparePromptPrefix(null, make(['前缀']))).toMatchObject({ kind: 'unavailable' })
})
