import { expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { configureDeepSeek } from '../../src/backend/llm/deepseek-chat.js'
import { configureChatGPTSearch } from '../../src/backend/llm/chatgpt-responses.js'
import { reasoningOptions } from '../../src/backend/llm/adapters.js'
import { Agent } from '../../src/backend/llm/interface.js'
import { Conversations } from '../../src/backend/conversation/interface.js'
import { Settings } from '../../src/backend/settings/interface.js'
import { characterContext } from '../../src/backend/llm/context.js'
import {
  normalizeConnection,
  requiresStableThinkingPrefix
} from '../../src/backend/llm/connections.js'
import { defaultSettings } from '../../src/backend/core/defaults.js'
import { historyRows } from '../../src/renderer/src/features/home/history.js'

const answer = JSON.stringify({
  lines: [{ speaker: '角色', text: '测试完成', translation: null, emotion: 'happiness' }]
})

test('SDK 收到完整首句后即可开始准备，直到 SSE 结束才发布正式响应', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  input.options.reasoning.enabled = false
  input.characters[0].deliveries = [{ id: 'comforting', name: '安抚', description: '安慰时使用' }]
  input.characters[0].voiceStyles = [{ id: 'polite', name: '礼貌', description: '初次见面时使用' }]
  const preview = vi.fn()
  let stream
  const transport = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller
          }
        }),
        {
          headers: { 'content-type': 'text/event-stream' }
        }
      )
  )
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch: transport })
  const { turn, observer } = recorder(input, agent)
  const task = agent.run(input, { ...observer, onFirstLine: preview })
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  const send = (content, finish_reason = null) =>
    stream.enqueue(
      new TextEncoder().encode(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: { content }, finish_reason }]
          }) +
          '\n\n'
      )
    )
  const first = {
    speaker: '角色',
    text: '「不同的 } 和 "」',
    emotion: 'like',
    delivery: 'comforting',
    voiceStyle: 'polite'
  }
  const object = JSON.stringify(first)
  send('{"lines":[' + object.slice(0, -1))
  send('}')
  try {
    await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0][0]).toMatchObject({
      text: first.text,
      delivery: 'comforting',
      voiceStyle: 'polite',
      emotion: 'like'
    })
    expect(turn.messages).toHaveLength(1)
  } finally {
    send(
      ',' +
        JSON.stringify({ ...first, text: '下一句', delivery: 'unknown', voiceStyle: 'unknown' }) +
        ']}',
      'stop'
    )
    stream.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
    stream.close()
    await task
  }
  const lines = turn.messages.at(-1).parts.at(-1).lines
  expect(lines).toHaveLength(2)
  expect(lines[0].delivery).toBe('comforting')
  expect(lines[0].voiceStyle).toBe('polite')
  expect(lines[1]).not.toHaveProperty('voiceStyle')
  expect(JSON.parse(transport.mock.calls[0][1].body).messages.at(-1).content).toContain(
    'polite（礼貌）初次见面时使用'
  )
  expect(lines[1]).not.toHaveProperty('delivery')
  expect(JSON.parse(transport.mock.calls[0][1].body).messages.at(-1).content).toContain(
    'comforting（安抚）'
  )
})

test('模型只能使用当前说话角色的声线，旧角色无需新增输出字段', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  const agent = new Agent({ credential: () => 'fixture', assets: {} })
  const old = input.characters[0]
  const styled = {
    ...old,
    name: '另一位',
    displayName: '另一位',
    id: 'other',
    deliveries: [{ id: 'softly', name: '悄悄话', description: '担心打扰别人' }],
    voiceStyles: [{ id: 'polite', name: '礼貌', description: '正式场合' }]
  }
  const line = {
    speaker: '角色',
    text: '你好',
    emotion: 'like',
    voiceStyle: 'polite',
    delivery: 'softly'
  }
  input.characters.push(styled)
  const lines = agent.lines(
    JSON.stringify({ lines: [line, { ...line, speaker: '另一位' }] }),
    input
  )
  expect(lines[0]).not.toHaveProperty('voiceStyle')
  expect(lines[1].voiceStyle).toBe('polite')
  expect(lines[0]).not.toHaveProperty('delivery')
  expect(lines[1].delivery).toBe('softly')
})

test('忽略流式参数的兼容端点复用已返回的 JSON，整轮只发一次请求', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  input.options.reasoning.enabled = false
  const fetch = vi.fn(async () => json(completion({ content: answer })))
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  const { turn, observer } = recorder(input, agent)
  await agent.run(input, { ...observer, onFirstLine: vi.fn() })
  expect(JSON.parse(fetch.mock.calls[0][1].body).stream).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(turn.messages.at(-1).parts.at(-1).lines[0].text).toBe('测试完成')
})

test('官方 Responses 请求摘要时保留选择的强度，只影响支持的连接和模型', () => {
  const connection = requestFor('openai', 'responses', 'gpt-6.2-sol').connection
  connection.baseUrl = 'https://api.openai.com/v1'
  const enabled = { enabled: true, effort: 'high' }
  expect(reasoningOptions(connection, enabled).openai).toMatchObject({
    reasoningSummary: 'auto',
    reasoningEffort: 'high'
  })
  for (const options of [
    reasoningOptions(connection, { enabled: false }),
    reasoningOptions({ ...connection, modelId: 'o1-mini' }, enabled),
    reasoningOptions({ ...connection, baseUrl: 'https://fixture.invalid/v1' }, enabled),
    reasoningOptions({ ...connection, protocol: 'chat-completions' }, enabled)
  ])
    expect(options.openai).not.toHaveProperty('reasoningSummary')
})

test.each(['https://api.deepseek.com', 'https://api.deepseek.com/v1'])(
  '旧版导入的官方 DeepSeek 连接使用默认思考设置发出聊天请求：%s',
  async (baseUrl) => {
    const settings = new Settings({ directory: tmpdir(), assets: { registerOwnerReader() {} } })
    const saved = {
      id: 'legacy-deepseek',
      provider: 'deepseek',
      protocol: 'chat-completions',
      baseUrl,
      models: [{ id: 'deepseek-flash', declared: {}, overrides: {} }]
    }
    const request = requestFor(saved.provider, saved.protocol, 'deepseek-flash')
    request.connection = await settings.resolveDefinition(
      saved,
      request.connection.modelId,
      'fixture'
    )
    const transport = vi.fn(async () => json(completion({ content: answer })))
    const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch: transport })
    const { turn, observer } = recorder(request, agent)
    await expect(agent.run(request, observer)).resolves.toMatchObject({ status: 'completed' })
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, init] = transport.mock.calls[0]
    expect(String(url)).toBe(baseUrl + '/chat/completions')
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'enabled' }
    })
    expect(turn.messages.at(-1).parts.at(-1).lines[0].text).toBe('测试完成')

    saved.models[0].overrides = { reasoning: { status: 'unsupported', source: 'manual-override' } }
    request.connection = await settings.resolveDefinition(
      saved,
      request.connection.modelId,
      'fixture'
    )
    await expect(agent.run(request, observer)).rejects.toHaveProperty(
      'problem.code',
      'unsupported_reasoning'
    )
    expect(transport).toHaveBeenCalledTimes(1)

    saved.models[0].overrides = {}
    saved.baseUrl = 'https://fixture.invalid/v1'
    request.connection = await settings.resolveDefinition(
      saved,
      request.connection.modelId,
      'fixture'
    )
    await expect(agent.run(request, observer)).rejects.toHaveProperty(
      'problem.code',
      'unsupported_reasoning'
    )
    expect(transport).toHaveBeenCalledTimes(1)
  }
)

test('禁用后工具报文不变，调用被拒绝且无副作用，并交付匹配的失败结果继续回答', async () => {
  const requests = []
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  const execute = vi.fn(async () => ({ status: 'succeeded', value: 'ok' }))
  input.tools[0].execute = execute
  input.toolDefinitions = input.tools.map(({ name, description, parametersSchema }) => ({
    name,
    description,
    parametersSchema
  }))
  const agent = new Agent({
    credential: () => 'fixture',
    assets: {},
    fetch: async (_, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      if (body.messages.at(-1).role === 'tool') return json(completion({ content: answer }))
      return json(
        completion({
          content: '',
          tool_calls: [
            {
              id: 'one',
              type: 'function',
              function: { name: 'echo', arguments: '{"value":"hello"}' }
            }
          ]
        })
      )
    }
  })
  const enabled = recorder(input, agent)
  await agent.run(input, enabled.observer)
  expect(execute).toHaveBeenCalledTimes(1)
  input.tools = []
  const disabled = recorder(input, agent)
  await agent.run(input, disabled.observer)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(requests[0].tools).toEqual(requests[2].tools)
  expect(disabled.turn.messages.find((message) => message.kind === 'tool-result')).toMatchObject({
    callId: 'one',
    outcome: { status: 'failed', problem: { code: 'tool_disabled', retryable: false } }
  })
  expect(requests[3].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'one' })
})

test('工具结果令本轮超限时不发第二次请求，不重跑工具，保留调用与结果', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  const execute = vi.fn(async () => ({ status: 'succeeded', value: '巨大结果'.repeat(5000) }))
  input.tools[0].execute = execute
  const transport = vi.fn(async () =>
    json(
      completion({
        content: '',
        tool_calls: [
          {
            id: 'one',
            type: 'function',
            function: { name: 'echo', arguments: '{"value":"hello"}' }
          }
        ]
      })
    )
  )
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch: transport })
  const initial = await agent.inspectContext(input)
  input.connection.capabilities.contextTokens =
    initial.estimatedInputTokens + initial.reservedOutputTokens + 300
  const saved = recorder(input, agent)
  await expect(agent.run(input, saved.observer)).rejects.toHaveProperty(
    'problem.code',
    'context_over_budget'
  )
  expect(transport).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(saved.turn.messages.at(-1)).toMatchObject({
    kind: 'tool-result',
    outcome: { status: 'succeeded' }
  })
})

test('官方联网保留用户链接、日期和网页签名，下一轮无需重复索取标题', async () => {
  const req = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
  req.connection.baseUrl = 'https://api.deepseek.com/v1'
  req.input.message.text = '请阅读 https://example.org/article'
  req.tools = ['web_search', 'read_url', 'get_current_datetime'].map((name) => ({
    ...req.tools[0],
    name
  }))
  req.toolDefinitions = [...req.tools, { ...req.tools[0], name: 'echo' }]
  const chat = { mode: req.mode, turns: [], meta: {} }
  configureDeepSeek(req, chat)
  const signature = [
    {
      index: 0,
      calls: [
        {
          index: 0,
          type: 'deepseek_read_url',
          status: 'completed',
          page: { url: 'https://example.org/article', title: '示例' },
          signature: 'fixture-signature'
        }
      ]
    }
  ]
  const bodies = []
  const snapshots = []
  req.diagnostics = {
    captureEnabled: true,
    recordStep: ({ snapshot }) => snapshots.push(snapshot)
  }
  const wireResponse = completion({
    content: answer,
    title: '示例标题',
    server_tool_calls: signature
  })
  let wireRequestDigest
  const agent = new Agent({
    credential: () => 'fixture',
    assets: {},
    fetch: async (_, init) => {
      bodies.push(JSON.parse(init.body))
      wireRequestDigest = createHash('sha256').update(init.body).digest('hex')
      const response = json(wireResponse)
      response.headers.set('x-ds-request-id', 'fixture-wire-id')
      return response
    }
  })
  const original = recorder(req, agent)
  const updates = []
  const onResponse = async (update) => {
    updates.push(update)
    await original.observer.onResponse(update)
  }
  await agent.run(req, { ...original.observer, onResponse })
  expect(bodies[0].tools).toEqual([{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }])
  expect(bodies[0].messages.at(-2)).toMatchObject({
    role: 'latest_reminder',
    content: expect.stringMatching(/^\d{4}-\d\d-\d\d,星期.,,App,中文$/)
  })
  expect(bodies[0].messages.at(-1)).toMatchObject({
    role: 'user',
    content: expect.stringContaining('https://example.org/article')
  })
  expect(bodies[0].title).toEqual({ enabled: true })
  expect(snapshots[0].outbound.attempts[0]).toMatchObject({
    requestBody: bodies[0],
    requestBodySha256: wireRequestDigest,
    responseHeaders: { 'x-ds-request-id': 'fixture-wire-id' },
    responseCapture: { format: 'json', complete: true, truncated: false },
    responseBody: wireResponse
  })
  expect(updates[0].title).toBe('示例标题')
  expect(updates[0].protocol.providerOptions.deepseek.server_tool_calls).toEqual(signature)
  expect(updates[0].protocol.serverWeb.calls[0]).toMatchObject({
    toolName: 'read_url',
    outcome: { status: 'succeeded' },
    sources: [{ url: 'https://example.org/article' }]
  })
  original.turn.reminder = req.deepseek.reminder
  req.history = [original.turn]
  chat.turns = [original.turn]
  req.tools = ['read_url', 'get_current_datetime'].map((name) => ({
    ...requestFor('deepseek', 'chat-completions', 'deepseek-flash').tools[0],
    name
  }))
  configureDeepSeek(req, chat)
  req.input.message = { ...req.input.message, text: '上一页是什么？' }
  await agent.run(req, recorder(req, agent).observer)
  expect(bodies[1].title).toBeUndefined()
  expect(bodies[1].messages.find((m) => m.role === 'assistant').server_tool_calls).toEqual(
    signature
  )
  expect(bodies[1].messages.filter((m) => m.role === 'latest_reminder')).toHaveLength(2)
})

test.each([false, true])('ChatGPT 搜索与本地函数同轮协作（搜索单独返回：%s）', async (split) => {
  const request = requestFor('chatgpt', 'responses', 'gpt-6.2-sol')
  request.connection.baseUrl = 'https://api.openai.com/v1'
  const localSearch = vi.fn()
  request.tools.push({ ...request.tools[0], name: 'web_search', execute: localSearch })
  request.tools[0].execute = vi.fn(request.tools[0].execute)
  configureChatGPTSearch(request)

  const url = 'https://example.org/article'
  const source = { url, title: '示例网页' }
  const webCall = {
    type: 'web_search_call',
    id: 'ws_1',
    status: 'completed',
    action: { type: 'search', query: '测试', sources: [{ type: 'url', url }] }
  }
  const functionCall = {
    type: 'function_call',
    id: 'fc_1',
    call_id: 'call_1',
    name: 'echo',
    namespace: 'dsakiko',
    arguments: '{"value":"本地结果"}',
    status: 'completed'
  }
  const finalMessage = {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    status: 'completed',
    content: [
      {
        type: 'output_text',
        text: answer,
        annotations: [{ type: 'url_citation', ...source, start_index: 0, end_index: 2 }]
      }
    ]
  }
  const summary = (id, text) => ({
    type: 'reasoning',
    id,
    encrypted_content: 'encrypted-' + id,
    summary: [{ type: 'summary_text', text }]
  })
  const searches = [
    summary('rs_1', '先查资料'),
    webCall,
    { type: 'web_search_call', id: 'ws_2', status: 'failed' },
    summary('rs_2', '已查完资料')
  ]
  const outputs = split
    ? [searches, [functionCall], [finalMessage]]
    : [[...searches, functionCall], [finalMessage]]
  const transport = vi.fn(async () => {
    const events = outputs.shift().map((item, output_index) => ({
      type: 'response.output_item.done',
      output_index,
      item
    }))
    events.push({
      type: 'response.completed',
      response: {
        id: 'resp_1',
        created_at: 1,
        model: request.connection.modelId,
        status: 'completed',
        output: [],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }
      }
    })
    return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
  })
  const agent = new Agent({ credential: () => async () => 'fixture', assets: {}, fetch: transport })
  const { turn, observer } = recorder(request, agent)
  await expect(agent.run(request, observer)).resolves.toMatchObject({ status: 'completed' })
  expect(transport).toHaveBeenCalledTimes(split ? 3 : 2)
  const bodies = transport.mock.calls.map(([, options]) => JSON.parse(options.body))
  const first = bodies[0]
  expect(first.reasoning).toEqual({ summary: 'auto' })
  const last = bodies.at(-1)
  expect(first).toMatchObject({
    store: false,
    stream: true,
    tools: [
      { type: 'namespace', name: 'dsakiko', tools: [{ name: 'echo' }] },
      { type: 'web_search' }
    ]
  })
  for (const body of bodies.slice(1))
    expect(body.input.filter((item) => item.type === 'web_search_call')).toEqual([webCall])
  expect(last.input.filter((item) => item.type === 'function_call_output')).toEqual([
    {
      type: 'function_call_output',
      call_id: 'call_1',
      output: JSON.stringify({ status: 'succeeded', value: { value: '本地结果' } })
    }
  ])
  expect(last.input.find((item) => item.type === 'function_call')).toMatchObject({
    namespace: 'dsakiko',
    name: 'echo',
    call_id: 'call_1'
  })
  expect(request.tools[0].execute).toHaveBeenCalledOnce()
  expect(localSearch).not.toHaveBeenCalled()
  const rows = historyRows({ chat: { mode: request.mode, turns: [turn] } })
  expect(rows.filter((row) => row.kind === 'reasoning').map((row) => row.text)).toEqual([
    '先查资料',
    '已查完资料'
  ])
  expect(rows.slice(1, 5).map((row) => row.kind)).toEqual([
    'reasoning',
    'tools',
    'reasoning',
    'tools'
  ])
  expect(rows.filter((row) => row.kind === 'tools').flatMap((row) => row.tools)).toMatchObject([
    { toolName: '搜索网页', outcome: { status: 'succeeded' }, sources: [{ url }] },
    { toolName: '搜索网页', outcome: { status: 'failed' }, display: 'OpenAI 网页搜索失败。' },
    { toolName: 'echo', outcome: { status: 'succeeded' } }
  ])
  expect(rows.find((row) => row.kind === 'sources')?.sources).toEqual([source])
})

test('ChatGPT 搜索关闭时移除搜索声明，OpenAI API Key 连接保留本地搜索', () => {
  const subscription = requestFor('chatgpt', 'responses', 'gpt-6.2-sol')
  const search = { ...subscription.tools[0], name: 'web_search' }
  subscription.toolDefinitions = [search]
  configureChatGPTSearch(subscription)
  expect(subscription.chatgptWebSearch).toBe(false)
  expect(subscription.toolDefinitions).toEqual([])

  const apiKey = requestFor('openai', 'responses', 'gpt-6.2-sol')
  apiKey.tools = [search]
  configureChatGPTSearch(apiKey)
  expect(apiKey.chatgptWebSearch).toBeUndefined()
  expect(apiKey.tools).toEqual([search])
})

test('ChatGPT 拒绝原生搜索时返回具体原因且不切换博查', async () => {
  const request = requestFor('chatgpt', 'responses', 'gpt-6.2-sol')
  request.connection.baseUrl = 'https://api.openai.com/v1'
  const localSearch = vi.fn()
  request.tools.push({ ...request.tools[0], name: 'web_search', execute: localSearch })
  configureChatGPTSearch(request)
  const transport = vi.fn(async () =>
    Response.json({ error: { code: 'unsupported_value', param: 'tools[1].type' } }, { status: 400 })
  )
  const agent = new Agent({ credential: () => async () => 'fixture', assets: {}, fetch: transport })
  await expect(agent.run(request, recorder(request, agent).observer)).rejects.toHaveProperty(
    'problem',
    {
      code: 'web_search_unsupported',
      message: '当前 ChatGPT 订阅模型不支持原生网页搜索。',
      retryable: false
    }
  )
  expect(transport).toHaveBeenCalledOnce()
  expect(localSearch).not.toHaveBeenCalled()
})

test('ChatGPT 流未确认完成时不接受已经收到的原生搜索结果', async () => {
  const request = requestFor('chatgpt', 'responses', 'gpt-6.2-sol')
  request.connection.baseUrl = 'https://api.openai.com/v1'
  request.tools.push({ ...request.tools[0], name: 'web_search' })
  configureChatGPTSearch(request)
  const transport = async () =>
    new Response(
      'data: ' +
        JSON.stringify({
          type: 'response.output_item.done',
          output_index: 0,
          item: { type: 'web_search_call', id: 'ws_1', status: 'completed' }
        }) +
        '\n\n'
    )
  const agent = new Agent({ credential: () => async () => 'fixture', assets: {}, fetch: transport })
  const { turn, observer } = recorder(request, agent)
  await expect(agent.run(request, observer)).rejects.toHaveProperty(
    'problem.code',
    'incomplete_response'
  )
  expect(turn.messages.map((item) => item.kind)).toEqual(['user'])
})

function requestFor(provider, protocol, modelId) {
  return {
    turnId: 'turn-1',
    mode: 'single-character',
    characters: [
      {
        id: 'actor',
        formId: 'default',
        name: '角色',
        displayName: '角色',
        description: '用于测试',
        modelVersion: 'v2',
        performances: { motions: [], expressions: [] }
      }
    ],
    userPersona: null,
    history: [],
    scenario: null,
    supplementalContext: [],
    input: {
      kind: 'message',
      message: { kind: 'user', source: { kind: 'manual' }, text: '请调用 echo', attachments: [] }
    },
    options: {
      ...structuredClone(defaultSettings.generation),
      language: 'Chinese',
      translationLanguage: null,
      maxOutputTokens: 2048,
      reasoning: { enabled: true, effort: null },
      limits: { maxSteps: 4, maxRequestRetries: 0, maxFormatRepairs: 1 }
    },
    connection: {
      connectionId: 'connection',
      provider,
      protocol,
      modelId,
      baseUrl: 'https://fixture.invalid/v1',
      credentialScope: 'scope',
      behavior: 'generic',
      attachmentTransport: 'inline',
      capabilities: {
        contextTokens: 100000,
        reasoning: { status: 'supported' },
        reasoningEfforts: ['low', 'high']
      }
    },
    tools: [
      {
        name: 'echo',
        mode: 'sync',
        description: '返回给定值',
        parametersSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
          additionalProperties: false
        },
        execute: async (input) => ({ status: 'succeeded', value: input })
      }
    ]
  }
}

function recorder(request, agent) {
  const turn = {
    turnId: request.turnId,
    characterContext: characterContext(request),
    runtimeControls: agent.runtimeControls(request),
    messages: [structuredClone(request.input.message)]
  }
  return {
    turn,
    observer: {
      onResponse: async (update) =>
        turn.messages.push({
          id: update.responseId,
          kind: 'assistant',
          parts: update.appendParts,
          protocol: update.protocol
        }),
      onToolResult: async (result) => turn.messages.push({ ...result, toolName: 'echo' })
    }
  }
}

function json(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

function completion(message) {
  return {
    id: 'completion',
    object: 'chat.completion',
    created: 1,
    model: 'test',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', ...message },
        finish_reason: message.tool_calls ? 'tool_calls' : 'stop'
      }
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  }
}

test('DeepSeek 原样回放旧控制块、工具链与追加提示，第三轮保持第二轮前缀', async () => {
  const requests = []
  const replies = [
    {
      content: '',
      reasoning_content: '需要查询。',
      tool_calls: [
        { id: 'one', type: 'function', function: { name: 'echo', arguments: '{"value":"ok"}' } }
      ]
    },
    { content: '需要修复的台词', reasoning_content: '已取到结果。' },
    { content: answer, reasoning_content: '已修复。' },
    ...Array(2).fill({
      content: JSON.stringify({
        lines: [{ speaker: '新人格', text: '叫我新人格。', emotion: 'happiness' }]
      }),
      reasoning_content: '本轮使用新自称。'
    })
  ]
  const agent = new Agent({
    credential: () => 'fixture',
    assets: {},
    fetch: async (_, init) => {
      requests.push(JSON.parse(init.body))
      return json(completion(replies[requests.length - 1]))
    }
  })
  const first = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
  first.connection.baseUrl = 'https://api.deepseek.com/v1'
  const chat = { mode: first.mode, turns: [], meta: { extensions: { manualTitle: true } } }
  configureDeepSeek(first, chat)
  const original = recorder(first, agent)
  await agent.run(first, {
    ...original.observer,
    readPerformanceCapabilities: async () =>
      requests.length === 1 ? [{ ...first.characters[0], modelVersion: 'v3' }] : []
  })
  const firstControl = original.turn.runtimeControls.text
  expect(firstControl).not.toContain('历史轮次的控制块')
  for (const { messages } of requests) expect(messages[2].content).toContain(firstControl)
  expect(requests[1].messages.at(-1).content).toContain('[performance_update]')
  expect(requests[2].messages.at(-1).content).toContain('上一响应的台词格式有误')

  // 工具续写时已经回传的服装目录可以继承。切换连接后该追加提示不再回放，必须补发。
  const afterChange = {
    ...first,
    history: [original.turn],
    characters: [{ ...first.characters[0], modelVersion: 'v3' }]
  }
  expect(agent.runtimeControls(afterChange)).toMatchObject({ mode: 'inherit', sent: {} })
  const otherConnection = {
    ...afterChange,
    connection: { ...first.connection, connectionId: 'other' }
  }
  expect(Object.keys(agent.runtimeControls(otherConnection).sent)).toContain('catalog:0')

  const second = {
    ...first,
    turnId: 'turn-2',
    history: JSON.parse(JSON.stringify([original.turn])),
    input: { kind: 'message', message: { ...first.input.message, text: '现在叫什么？' } },
    characters: [
      { ...first.characters[0], formId: 'new', displayName: '新人格', selfNameMode: 'form' }
    ]
  }
  const replay = recorder(second, agent)
  await agent.run(second, replay.observer)
  expect(requests[3].messages.slice(0, requests[2].messages.length)).toEqual(requests[2].messages)
  expect(requests[3].messages.at(-1).content).toContain(replay.turn.runtimeControls.text)
  expect(replay.turn.runtimeControls.mode).toBe('partial')
  expect(replay.turn.runtimeControls.text).not.toContain('允许调用的工具名称')
  expect(replay.turn.messages.at(-1).parts.at(-1).lines[0]).toMatchObject({
    speakerLabel: '新人格',
    text: '叫我新人格。'
  })

  const third = {
    ...second,
    turnId: 'turn-3',
    history: JSON.parse(JSON.stringify([original.turn, replay.turn])),
    input: { kind: 'message', message: { ...second.input.message, text: '再说一遍。' } }
  }
  await agent.run(third, recorder(third, agent).observer)
  expect(requests[4].messages.slice(0, requests[3].messages.length)).toEqual(requests[3].messages)
})

const cases = [
  {
    provider: 'openrouter',
    protocol: 'chat-completions',
    model: 'vendor/model',
    response: (tool) =>
      completion(
        tool
          ? {
              content: '我先查一下。',
              reasoning_details: [
                {
                  type: 'reasoning.encrypted',
                  data: 'router-encrypted',
                  id: 'reasoning-1',
                  format: 'test',
                  index: 0
                }
              ],
              tool_calls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'echo', arguments: '{"value":"ok"}' }
                }
              ]
            }
          : { content: answer }
      ),
    verify: (body) => {
      expect(body.messages.find((item) => item.tool_calls)?.reasoning_details).toEqual([
        {
          type: 'reasoning.encrypted',
          data: 'router-encrypted',
          id: 'reasoning-1',
          format: 'test',
          index: 0
        }
      ])
    }
  },
  {
    provider: 'openai',
    protocol: 'chat-completions',
    model: 'gpt-5.5',
    response: (tool) =>
      completion(
        tool
          ? {
              content: null,
              tool_calls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'echo', arguments: '{"value":"ok"}' }
                }
              ]
            }
          : { content: answer }
      ),
    verify: (body) => {
      expect(body.max_completion_tokens).toBe(2048)
      expect(body).not.toHaveProperty('max_tokens')
      expect(body.messages.find((item) => item.tool_calls)).not.toHaveProperty('reasoning_content')
    }
  },
  {
    provider: 'deepseek',
    protocol: 'chat-completions',
    model: 'deepseek-flash',
    response: (tool) =>
      completion(
        tool
          ? {
              content: '我先查一下。',
              reasoning_content: '需要工具',
              tool_calls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'echo', arguments: '{"value":"ok"}' }
                }
              ]
            }
          : { content: answer, reasoning_content: '完成' }
      ),
    verify: (body) => {
      expect(body.messages.find((item) => item.tool_calls)?.reasoning_content).toBe('需要工具')
      expect(body.messages.find((item) => item.tool_calls)?.content).toBe('我先查一下。')
      expect(body.thinking).toEqual({ type: 'enabled' })
    }
  },
  {
    provider: 'anthropic-compatible',
    protocol: 'anthropic-messages',
    model: 'claude-sonnet-5-5',
    response: (tool) => ({
      id: 'message',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: tool
        ? [
            { type: 'thinking', thinking: '', signature: 'signature-1' },
            { type: 'redacted_thinking', data: 'redacted-1' },
            { type: 'text', text: '我先查一下。' },
            { type: 'tool_use', id: 'call-1', name: 'echo', input: { value: 'ok' } }
          ]
        : [{ type: 'text', text: answer }],
      stop_reason: tool ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 }
    }),
    verify: (body) => {
      const content = body.messages.find((item) => item.role === 'assistant').content
      expect(content.map((part) => part.type)).toEqual([
        'thinking',
        'redacted_thinking',
        'text',
        'tool_use'
      ])
      expect(content[0]).toMatchObject({ thinking: '', signature: 'signature-1' })
      expect(content[1].data).toBe('redacted-1')
    }
  },
  {
    provider: 'responses-compatible',
    protocol: 'responses',
    model: 'gpt-5.5',
    response: (tool) => ({
      id: 'resp-1',
      object: 'response',
      created_at: 1,
      model: 'gpt-5.5',
      status: 'completed',
      output: tool
        ? [
            { type: 'reasoning', id: 'rs-1', summary: [], encrypted_content: 'encrypted-1' },
            {
              type: 'function_call',
              id: 'fc-1',
              call_id: 'call-1',
              name: 'echo',
              arguments: '{"value":"ok"}',
              status: 'completed'
            }
          ]
        : [
            {
              type: 'message',
              id: 'msg-1',
              role: 'assistant',
              phase: 'final_answer',
              status: 'completed',
              content: [{ type: 'output_text', text: answer, annotations: [] }]
            }
          ],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        total_tokens: 15,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 3 }
      }
    }),
    verify: (body) => {
      expect(body.store).toBe(false)
      expect(body).not.toHaveProperty('previous_response_id')
      expect(body).not.toHaveProperty('conversation')
      expect(body.input.find((item) => item.type === 'reasoning')).toMatchObject({
        id: 'rs-1',
        encrypted_content: 'encrypted-1'
      })
    }
  },
  {
    provider: 'gemini',
    protocol: 'google-generative-ai',
    model: 'gemini-3-pro-preview',
    response: (tool) => ({
      candidates: [
        {
          content: {
            role: 'model',
            parts: tool
              ? [
                  { text: '我先查一下。', thoughtSignature: 'text-signature' },
                  {
                    functionCall: { id: 'call-1', name: 'echo', args: { value: 'ok' } },
                    thoughtSignature: 'tool-signature'
                  }
                ]
              : [
                  { text: '已确认回复要点', thought: true },
                  { text: answer },
                  { text: '', thoughtSignature: 'final-signature' }
                ]
          },
          finishReason: 'STOP'
        }
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
    }),
    verify: (body) => {
      const parts = body.contents.find((item) => item.role === 'model').parts
      expect(parts.find((part) => part.functionCall)?.thoughtSignature).toBe('tool-signature')
      expect(parts.find((part) => part.text)?.thoughtSignature).toBe('text-signature')
    }
  }
]

for (const scenario of cases)
  test(`${scenario.protocol}：真实 SDK 工具循环、空推理元数据及跨轮 JSON 存档恢复`, async () => {
    const requests = []
    const agent = new Agent({
      credential: () => 'test-secret',
      assets: {},
      fetch: async (url, init) => {
        requests.push({ url: String(url), body: JSON.parse(init.body) })
        return json(scenario.response(requests.length === 1))
      }
    })
    const request = requestFor(scenario.provider, scenario.protocol, scenario.model)
    const { turn, observer } = recorder(request, agent)
    expect((await agent.run(request, observer)).status).toBe('completed')
    expect(requests).toHaveLength(2)
    scenario.verify(requests[1].body)
    expect(JSON.stringify(turn)).not.toContain('test-secret')
    expect(turn.runtimeControls.text).toMatch(/^\[runtime_controls\]/)
    const restored = JSON.parse(JSON.stringify(turn))
    const next = {
      ...request,
      history: [restored],
      input: { kind: 'message', message: { ...request.input.message, text: '下一轮' } }
    }
    await agent.run(next, recorder(next, agent).observer)
    scenario.verify(requests[2].body)
    const nextMessages = await agent.messages(next)
    const controls = nextMessages
      .filter(
        (item) => typeof item.content === 'string' && item.content.startsWith('[runtime_controls]')
      )
      .map((item) => item.content)
    expect(controls).toEqual([turn.runtimeControls.text])
    expect(agent.runtimeControls(next)).toMatchObject({ mode: 'inherit', text: '', sent: {} })
    const original = restored.messages.find((item) => item.kind === 'assistant')
    if (scenario.provider === 'anthropic-compatible') {
      next.connection = { ...next.connection, behavior: 'anthropic' }
      const filtered = await agent.messages(next)
      expect(
        filtered
          .filter((item) => item.role === 'assistant')
          .flatMap((item) => item.content)
          .some((part) => part.type === 'reasoning')
      ).toBe(false)
      expect(original.protocol.content[0].providerOptions.anthropic.signature).toBe('signature-1')
    }
    if (scenario.provider === 'gemini') {
      const saved = { chat: { mode: 'scripted-dialogue', turns: [restored] } }
      expect(historyRows(saved).filter((row) => row.kind === 'reasoning')).toMatchObject([
        { text: '已确认回复要点' }
      ])
      expect(historyRows(saved, Date.now(), false).some((row) => row.kind === 'reasoning')).toBe(
        false
      )
      expect(
        restored.messages.at(-1).protocol.content.at(-1).providerOptions.google.thoughtSignature
      ).toBe('final-signature')
    }
    // 切换服务后不能泄露此前连接的签名、密文或原始推理。
    next.connection = { ...next.connection, connectionId: 'another-service', behavior: 'generic' }
    const switched = JSON.stringify(await agent.messages(next))
    expect(switched).not.toContain('signature-1')
    expect(switched).not.toContain('encrypted-1')
    expect(switched).not.toContain('tool-signature')
    expect(switched).not.toContain('router-encrypted')
    // 编辑最终台词后，原始 JSON 响应不能覆盖用户修改。
    next.connection = request.connection
    restored.messages.at(-1).parts.find((part) => part.kind === 'dialogue').lines[0].text =
      '修改后的台词'
    expect(JSON.stringify(await agent.messages(next))).toContain('修改后的台词')
    restored.messages[0].text = '修改旧输入'
    expect(JSON.stringify(await agent.messages(next))).not.toContain('encrypted-1')
  })

test('预设、协议和行为策略独立；仅官方或显式声明的代理采用前缀绑定规则', () => {
  const base = {
    provider: 'anthropic-compatible',
    protocol: 'anthropic-messages',
    modelId: 'claude-sonnet-5-5',
    baseUrl: 'https://proxy.invalid/v1'
  }
  expect(requiresStableThinkingPrefix(base)).toBe(false)
  expect(requiresStableThinkingPrefix({ ...base, behavior: 'anthropic' })).toBe(true)
  expect(requiresStableThinkingPrefix({ ...base, baseUrl: 'https://api.anthropic.com/v1' })).toBe(
    true
  )
  expect(
    requiresStableThinkingPrefix({ ...base, behavior: 'anthropic', modelId: 'claude-sonnet-4-5' })
  ).toBe(false)
  expect(normalizeConnection({ provider: 'moonshot' })).toMatchObject({
    protocol: 'chat-completions',
    behavior: 'auto'
  })
  expect(
    normalizeConnection({
      provider: 'moonshot',
      protocol: 'anthropic-messages',
      baseUrl: 'https://proxy.invalid/v1'
    }).protocol
  ).toBe('anthropic-messages')
  expect(() =>
    normalizeConnection({
      provider: 'openai-compatible',
      baseUrl: 'https://user:secret@example.com'
    })
  ).toThrow()
})

test.each([
  ['连续失败', false, false, false],
  ['纠正时调用本地工具后仍失败', false, true, false],
  ['联网后仍失败', false, false, true],
  ['纠正成功', true, false, false]
])('下一轮只回放已采纳的纠正过程：%s', async (_, success, local, web) => {
  const request = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
  request.connection.baseUrl = 'https://api.deepseek.com/v1'
  const chat = { mode: request.mode, turns: [], meta: { extensions: { manualTitle: true } } }
  if (web) request.tools.push({ ...request.tools[0], name: 'read_url' })
  configureDeepSeek(request, chat)
  const signature = [{ index: 0, calls: [{ type: 'deepseek_read_url', signature: 'saved' }] }]
  const replies = [
    {
      content: '首答格式错误',
      reasoning_content: '失败的思考',
      ...(web && { server_tool_calls: signature })
    },
    ...(local
      ? [
          {
            content: '',
            tool_calls: [
              {
                id: 'one',
                type: 'function',
                function: { name: 'echo', arguments: '{"value":"ok"}' }
              }
            ]
          }
        ]
      : []),
    { content: success ? answer : '纠正也失败' },
    { content: answer }
  ]
  const bodies = []
  const agent = new Agent({
    credential: () => 'fixture',
    assets: {},
    fetch: async (_, init) => {
      bodies.push(JSON.parse(init.body))
      return json(completion(replies.shift()))
    }
  })
  const { turn, observer } = recorder(request, agent)
  const result = agent.run(request, observer)
  if (success) await result
  else await expect(result).rejects.toHaveProperty('problem.code', 'invalid_output')
  expect(JSON.stringify(bodies[1])).toContain('上一响应的台词格式有误')
  const [input, ...responses] = turn.messages
  chat.turns.push({
    id: turn.turnId,
    meta: { characterContext: turn.characterContext, runtimeControls: turn.runtimeControls },
    messages: [{ id: 'input', kind: 'user', source: input.source, content: input }, ...responses]
  })
  const stored = JSON.parse(JSON.stringify(chat))
  const history = Object.create(Conversations.prototype).history(chat)
  expect(chat).toEqual(stored)
  expect(JSON.stringify(chat)).toContain('首答格式错误')
  const next = { ...request, turnId: 'next', history, runtimeControls: undefined }
  next.input = { kind: 'message', message: { ...input, text: '继续聊吧' } }
  await agent.run(next, recorder(next, agent).observer)
  const sent = bodies.at(-1).messages
  const text = JSON.stringify(sent)
  expect(text).toContain('请调用 echo')
  expect(text).toContain('继续聊吧')
  expect(text.includes('首答格式错误')).toBe(success)
  expect(text.includes('上一响应的台词格式有误')).toBe(success)
  expect(text).not.toContain('纠正也失败')
  if (!success) expect(text).not.toContain('失败的思考')
  if (local) {
    expect(sent.find((m) => m.role === 'assistant').tool_calls[0].id).toBe('one')
    expect(sent.find((m) => m.role === 'tool').tool_call_id).toBe('one')
  }
  if (web) expect(sent.find((m) => m.role === 'assistant')?.server_tool_calls).toEqual(signature)
})

test('格式修复保留上一响应，不重复执行工具；摘要不包含协议密文', async () => {
  const requests = []
  const agent = new Agent({
    credential: () => 'test',
    assets: {},
    generate: async (options) => {
      requests.push(structuredClone({ messages: options.messages, prompt: options.prompt }))
      const text = requests.length === 1 ? '不是 JSON' : answer
      return { text, content: [{ type: 'text', text }] }
    }
  })
  const request = requestFor('openai-compatible', 'chat-completions', 'test')
  const { turn, observer } = recorder(request, agent)
  await agent.run(request, observer)
  expect(requests[1].messages.at(-2).content[0].text).toBe('不是 JSON')
  await agent.compress({ ...request, history: [turn] })
  expect(requests.at(-1).prompt).not.toContain('projectionFingerprint')
})

test('本地修复只回放干净台词，诊断统计不包含模型正文', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  const steps = []
  input.diagnostics = { recordStep: (step) => steps.push(step) }
  const agent = new Agent({
    credential: () => 'test',
    assets: {},
    generate: async () => ({ text: '额外旁白 {"lines":[{"text":"保密正文"}]} 以上' })
  })
  const { turn, observer } = recorder(input, agent)
  await agent.run(input, observer)
  expect(steps).toHaveLength(1)
  expect(steps[0].dialogue.result).toBe('本地修复成功')
  expect(JSON.stringify(steps[0].dialogue)).not.toContain('保密正文')
  const messages = await agent.messages({ ...input, history: [turn] })
  const text = messages.find((m) => m.role === 'assistant').content[0].text
  expect(JSON.parse(text).lines[0]).toMatchObject({
    speaker: '角色',
    emotion: 'neutral',
    text: '保密正文'
  })
  expect(text).not.toContain('额外旁白')
})

test.each(['补译', '补译改写原文', '补译索引错误', '拒绝调用工具'])(
  '补译撤下原生和本地工具，只提交一次最终台词：%s',
  async (mode) => {
    const input = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
    input.connection.baseUrl = 'https://api.deepseek.com/v1'
    input.options.translationLanguage = 'Chinese'
    input.options.language = 'Japanese'
    input.options.limits.maxFormatRepairs = 2
    input.tools.push({ ...input.tools[0], name: 'read_url' })
    input.tools[0].execute = vi.fn()
    configureDeepSeek(input, {
      mode: input.mode,
      turns: [],
      meta: { extensions: { manualTitle: true } }
    })
    const line = { speaker: '角色', text: '大丈夫？', emotion: 'like' }
    const steps = [],
      bodies = []
    input.diagnostics = { recordStep: (step) => steps.push(step) }
    const patch = {
      补译: { content: JSON.stringify({ translations: [{ index: 1, translation: '没事吧？' }] }) },
      补译改写原文: {
        content: JSON.stringify({ lines: [{ ...line, text: '改变了原文', translation: '改写' }] })
      },
      补译索引错误: {
        content: JSON.stringify({ translations: [{ index: 2, translation: '编号错了' }] })
      },
      拒绝调用工具: {
        content: '',
        tool_calls: [
          {
            id: 'blocked',
            type: 'function',
            function: { name: 'echo', arguments: '{"value":"no"}' }
          }
        ]
      }
    }[mode]
    const replies = [
      { content: JSON.stringify({ lines: [line] }) },
      patch,
      { content: JSON.stringify({ lines: [{ ...line, translation: '没事吧？' }] }) }
    ]
    const agent = new Agent({
      credential: () => 'fixture',
      assets: {},
      fetch: async (_, init) => {
        bodies.push(JSON.parse(init.body))
        return json(completion(replies.shift()))
      }
    })
    const { turn, observer } = recorder(input, agent)
    await agent.run(input, observer)
    expect(bodies[0].tools).toHaveLength(2)
    expect(bodies[1].tools ?? []).toHaveLength(0)
    expect(bodies[1].messages.at(-1).content).toContain('第 1 条')
    expect(bodies[1].messages.at(-1).content).toContain('translations')
    expect(steps[1].dialogue.mode).toBe('补译')
    expect(input.tools[0].execute).not.toHaveBeenCalled()
    expect(bodies.length).toBe(mode === '补译' ? 2 : 3)
    if (bodies.length === 3) {
      expect(bodies[2].messages.at(-1).content).toContain('重新输出完整')
      expect(bodies[2].tools).toHaveLength(2)
      expect(steps[2].dialogue.mode).toBe('完整重写')
    }
    const parts = turn.messages.flatMap((m) => m.parts ?? []).filter((p) => p.kind === 'dialogue')
    expect(parts).toHaveLength(1)
    expect(parts[0].lines[0]).toMatchObject({ text: line.text, translation: '没事吧？' })
    const next = { ...input, history: JSON.parse(JSON.stringify([turn])) }
    expect(JSON.stringify(await agent.messages(next))).toContain('本次仅补译')
    next.connection = { ...input.connection, connectionId: 'other' }
    const projected = JSON.stringify(await agent.messages(next))
    expect(projected).not.toContain('本次仅补译')
    expect(projected).toContain('没事吧？')
  }
)

test('缺译首句可以预合成，补译前不发布，补译成功复用临时语音', async () => {
  const input = requestFor('openai-compatible', 'chat-completions', 'test')
  input.options.reasoning.enabled = false
  input.options.translationLanguage = 'Chinese'
  const preview = vi.fn(),
    discard = vi.fn()
  const text = JSON.stringify({
    lines: [{ text: 'こんにちは。', speaker: '角色', emotion: 'like' }]
  })
  const chunk = { choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] }
  const transport = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' }
      })
    )
    .mockImplementationOnce(async () => {
      expect(preview).toHaveBeenCalledOnce()
      expect(turn.messages.flatMap((m) => m.parts ?? [])).toHaveLength(0)
      return json(
        completion({
          content: JSON.stringify({ translations: [{ index: 1, translation: '你好。' }] })
        })
      )
    })
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch: transport })
  const { turn, observer } = recorder(input, agent)
  await agent.run(input, { ...observer, onFirstLine: preview, discardFirstLine: discard })
  expect(discard).not.toHaveBeenCalled()
  expect(turn.messages.at(-1).parts[0].lines[0]).toMatchObject({
    text: 'こんにちは。',
    translation: '你好。'
  })
})

function deepSeekRequest() {
  const request = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
  request.connection.baseUrl = 'https://api.deepseek.com/v1'
  request.options.limits.maxRequestRetries = 2
  request.options.limits.maxFormatRepairs = 2
  request.diagnostics = { recordStep: vi.fn() }
  configureDeepSeek(request, {
    mode: request.mode,
    turns: [],
    meta: { extensions: { manualTitle: true } }
  })
  return request
}

function filteredStream(text) {
  const packets = [{ content: text }, {}].map((delta, index) =>
    JSON.stringify({
      choices: [{ index: 0, delta, finish_reason: index ? 'content_filter' : null }]
    })
  )
  return new Response(
    packets.map((packet) => 'data: ' + packet + '\n\n').join('') + 'data: [DONE]\n\n',
    {
      headers: { 'content-type': 'text/event-stream' }
    }
  )
}

const restricted = {
  problem: {
    code: 'deepseek_content_filter',
    message:
      'DeepSeek 服务端限制。服务端判定内容敏感，因此未能提供完整回复。我们未对对话内容进行额外审核。',
    retryable: false
  }
}

test('DeepSeek 流结束标记为过滤时，完整台词仍能复用预合成并交给演出', async () => {
  const request = deepSeekRequest()
  const fetch = vi.fn(async () => filteredStream(answer))
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  const { turn, observer } = recorder(request, agent)
  const onFirstLine = vi.fn(),
    discardFirstLine = vi.fn()
  await agent.run(request, { ...observer, onFirstLine, discardFirstLine })
  expect(fetch).toHaveBeenCalledOnce()
  expect(onFirstLine).toHaveBeenCalledOnce()
  expect(discardFirstLine).not.toHaveBeenCalled()
  expect(turn.messages.at(-1).parts[0].lines[0].text).toBe('测试完成')
  expect(request.diagnostics.recordStep.mock.calls[0][0]).toMatchObject({
    safetySignal: 'content_filter',
    httpStatus: 200,
    status: 'completed',
    snapshot: null
  })
  expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty('safety_check')
})

test.each([
  ['空正文', '', false],
  ['外层未闭合', answer.slice(0, -2), false],
  ['第二句被截断', answer.slice(0, -2) + ',{"text":"还没', false],
  ['缺少译文', answer, true]
])('DeepSeek 过滤后%s，不提交、不纠正或补译', async (_, text, translate) => {
  const request = deepSeekRequest()
  if (translate) request.options.translationLanguage = 'Japanese'
  const fetch = vi.fn(async () => filteredStream(text))
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  const { turn, observer } = recorder(request, agent)
  const discardFirstLine = vi.fn()
  await expect(
    agent.run(request, { ...observer, onFirstLine: vi.fn(), discardFirstLine })
  ).rejects.toMatchObject(restricted)
  expect(fetch).toHaveBeenCalledOnce()
  expect(turn.messages).toHaveLength(1)
  expect(discardFirstLine).toHaveBeenCalled()
  expect(request.diagnostics.recordStep).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'failed', safetySignal: 'content_filter', httpStatus: 200 })
  )
})

test.each(['拦截请求', '拦截流式请求', '过滤空响应', '过滤工具调用'])(
  'DeepSeek 非正常返回时只请求一次，%s',
  async (kind) => {
    const request = deepSeekRequest()
    request.streaming = kind === '拦截流式请求'
    const execute = vi.spyOn(request.tools[0], 'execute')
    const fetch = vi.fn(async () => {
      if (kind.startsWith('拦截'))
        return Response.json(
          {
            error: {
              message: 'Content Exists Risk',
              type: 'invalid_request_error',
              code: 'invalid_request_error'
            }
          },
          { status: 400 }
        )
      const body = completion({ content: '' })
      if (kind === '过滤工具调用')
        body.choices[0].message.tool_calls = [
          { id: 'one', type: 'function', function: { name: 'echo', arguments: '{"value":"ok"}' } }
        ]
      body.choices[0].finish_reason = 'content_filter'
      return json(body)
    })
    const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
    const { turn, observer } = recorder(request, agent)
    await expect(agent.run(request, observer)).rejects.toMatchObject(restricted)
    expect(fetch).toHaveBeenCalledOnce()
    expect(turn.messages).toHaveLength(1)
    expect(execute).not.toHaveBeenCalled()
    const blocked = kind.startsWith('拦截')
    expect(request.diagnostics.recordStep.mock.calls[0][0]).toMatchObject({
      status: 'failed',
      httpStatus: blocked ? 400 : 200,
      safetySignal: blocked ? 'content_exists_risk' : 'content_filter',
      snapshot: null
    })
  }
)

test('普通 400 错误不归因于 DeepSeek 内容限制', async () => {
  const request = deepSeekRequest()
  const fetch = vi.fn(async () =>
    Response.json(
      { error: { message: 'invalid max_tokens', type: 'invalid_request_error' } },
      { status: 400 }
    )
  )
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  await expect(agent.run(request, recorder(request, agent).observer)).rejects.toHaveProperty(
    'problem.code',
    'model_request_failed'
  )
  const [step] = request.diagnostics.recordStep.mock.calls[0]
  expect(step.httpStatus).toBe(400)
  expect(step.safetySignal).toBeFalsy()
})

test('DeepSeek 受限摘要不写入残缺文本，也不重复请求', async () => {
  const request = deepSeekRequest()
  const fetch = vi.fn(async () => {
    const body = completion({ content: '未完成的摘要' })
    body.choices[0].finish_reason = 'content_filter'
    return json(body)
  })
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  await expect(agent.compress(request)).rejects.toMatchObject(restricted)
  expect(request.diagnostics.recordStep.mock.calls[0][0]).toMatchObject({
    phase: 'summary',
    safetySignal: 'content_filter',
    httpStatus: 200,
    status: 'failed'
  })
  expect(fetch).toHaveBeenCalledOnce()
})

test('第三方兼容端点的过滤标记不归因于 DeepSeek 官方', async () => {
  const request = requestFor('deepseek', 'chat-completions', 'deepseek-flash')
  const fetch = vi.fn(async () => filteredStream(''))
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  await expect(
    agent.run(request, { ...recorder(request, agent).observer, onFirstLine: vi.fn() })
  ).rejects.toHaveProperty('problem.code', 'empty_response')
})

test.each([true, false])('DeepSeek 不采集快照时仍保留审核用量，流式 %s', async (streaming) => {
  const request = deepSeekRequest()
  request.streaming = streaming
  const usage = {
    prompt_tokens: 850,
    completion_tokens: 247,
    completion_tokens_details: { reasoning_tokens: 90, safety_tokens: 53 }
  }
  const fetch = vi.fn(async () => {
    if (!streaming) return json({ ...completion({ content: answer }), usage })
    const chunks = [
      { choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }
    ]
    return new Response(
      chunks.map((c) => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    )
  })
  const agent = new Agent({ credential: () => 'fixture', assets: {}, fetch })
  await agent.run(request, recorder(request, agent).observer)
  expect(fetch).toHaveBeenCalledOnce()
  expect(request.diagnostics.recordStep.mock.calls[0][0]).toMatchObject({
    snapshot: null,
    safetySignal: null,
    usage: { inputTokens: 850, outputTokens: 247, reasoningTokens: 90, safetyTokens: 53 }
  })
})
