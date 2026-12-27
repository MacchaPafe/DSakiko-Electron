/**
 * 测试构建与本地开发专用的 Fake Protocol Server。
 * 仅监听 127.0.0.1（系统分配端口），每次启动生成独立实例 ID 与临时凭据。
 * 严禁在公开发行包中打包或挂载本模块。
 */

import http from 'node:http'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { failure, requireValue, SerialQueue } from '../core/support.js'
import { FAKE_DIAGNOSTIC_SCENARIOS } from '../../shared/contracts/diagnostics.js'
import { fakeReadPage, fakeToolFetch, fixtureStep } from './fake-scenarios.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024
export const FAKE_MODEL_ID = 'fake-chat-completions'
const RESPONSES_MODEL_ID = 'fake-responses'

/** @param {string} scenarioId 剧本 ID。 @param {string} [modelId] 当前模型。 @returns {string} 兼容此剧本的 Fake 模型。 */
function modelForScenario(scenarioId, modelId = FAKE_MODEL_ID) {
  if (scenarioId === 'responses') return RESPONSES_MODEL_ID
  if (scenarioId === 'slow_stream') return FAKE_MODEL_ID
  return modelId
}

/** @typedef {{scenarioId: string, fault: import('../../shared/contracts/diagnostics.js').FakeFaultConfig | null}} FakeScenarioSelection */

function publicScenarios(selections) {
  return Object.fromEntries(
    Array.from(selections, ([chatId, { scenarioId, fault }]) => [
      chatId,
      { scenarioId, fault: fault ? { ...fault } : null }
    ])
  )
}

function constantTimeEquals(left, right) {
  const a = Buffer.from(String(left ?? ''))
  const b = Buffer.from(String(right ?? ''))
  return a.length === b.length && timingSafeEqual(a, b)
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(failure('request_too_large', 'Fake 服务请求体超出大小上限。'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(failure('invalid_json', 'Fake 服务收到非法 JSON 请求。'))
      }
    })
    request.on('error', reject)
  })
}

/**
 * 从 runtime_controls 文本中提取说话人名称，保证生成的合法台词 JSON 通过严格校验。
 */
function extractSpeakerFromMessages(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const content = messages[i]?.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content
              .filter((part) => ['text', 'input_text', 'output_text'].includes(part?.type))
              .map((part) => part.text)
              .join('\n')
          : ''
    const match = text.match(/"speaker"\s*:\s*"([^"]+)"/)
    if (match?.[1]) return match[1]
  }
  return '丰川祥子'
}

function extractTranslationRequested(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const content = messages[i]?.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content
              .filter((part) => ['text', 'input_text', 'output_text'].includes(part?.type))
              .map((part) => part.text)
              .join('\n')
          : ''
    const match = text.match(/"translation"\s*:\s*(null|"[^"]*")/)
    if (match) return match[1] !== 'null'
  }
  return true
}

/**
 * 构建首版 format_repair 剧本的分步响应：
 * - 第 1 步：触发一次 export_document，usage 故意缺失缓存字段（cacheReported: false）。
 * - 第 2 步：收到工具结果后返回破损台词触发格式修复，usage 明确返回 cached_tokens: 0（0%）。
 * - 第 3 步：收到格式修复提示后返回合法台词 JSON，usage 返回正数 cached_tokens（正命中率），不再重复调用工具。
 */
function buildFormatRepairResponse(body, runState) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const callId = 'call_diag_export_' + runState.fixtureId
  const hasToolResult = messages.some(
    (item) => item?.role === 'tool' && item.tool_call_id === callId
  )
  const isRepairRetry =
    hasToolResult &&
    messages.some(
      (item) =>
        item?.role === 'user' &&
        typeof item.content === 'string' &&
        item.content.includes('上一响应的台词格式有误')
    )

  if (!hasToolResult && !runState.exportedOnce) {
    runState.exportedOnce = true
    return {
      id: 'fake-cmpl-' + randomUUID().slice(0, 8),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body?.model || FAKE_MODEL_ID,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: callId,
                type: 'function',
                function: {
                  name: 'export_document',
                  arguments: JSON.stringify({
                    filename: 'diag-format-repair.txt',
                    content: 'Diagnostic format_repair payload verified.',
                    overwrite: true
                  })
                }
              }
            ]
          },
          finish_reason: 'tool_calls'
        }
      ],
      // 第 1 步故意不提供缓存字段，验证「服务端未提供」路径。
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 48,
        total_tokens: 1248
      }
    }
  }

  if (!isRepairRetry && !runState.emittedBrokenOnce) {
    runState.emittedBrokenOnce = true
    return {
      id: 'fake-cmpl-' + randomUUID().slice(0, 8),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body?.model || FAKE_MODEL_ID,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: '这不是合法的台词 JSON，故意触发一次格式修复。'
          },
          finish_reason: 'stop'
        }
      ],
      // 第 2 步明确返回 cached_tokens: 0，验证 0% 命中率显示。
      usage: {
        prompt_tokens: 1450,
        completion_tokens: 32,
        total_tokens: 1482,
        prompt_tokens_details: { cached_tokens: 0 }
      }
    }
  }

  const speaker = extractSpeakerFromMessages(messages)
  const needsTranslation = extractTranslationRequested(messages)
  const validLines = {
    lines: [
      {
        speaker,
        text: '诊断文档已写入，格式修复验证通过。',
        translation: needsTranslation ? '诊断文档已写入，格式修复验证通过。' : null,
        emotion: 'happiness'
      }
    ]
  }
  return {
    id: 'fake-cmpl-' + randomUUID().slice(0, 8),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body?.model || FAKE_MODEL_ID,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: JSON.stringify(validLines)
        },
        finish_reason: 'stop'
      }
    ],
    // 第 3 步返回正数 cached_tokens，验证正命中率显示。
    usage: {
      prompt_tokens: 1600,
      completion_tokens: 44,
      total_tokens: 1644,
      prompt_tokens_details: { cached_tokens: 1280 }
    }
  }
}

function chatFixture(body, state, reply) {
  const usage = {
    prompt_tokens: 200,
    completion_tokens: 20,
    total_tokens: 220,
    ...(reply.cached == null ? {} : { prompt_tokens_details: { cached_tokens: reply.cached } })
  }
  return {
    id: 'fake-' + state.fixtureId + '-' + state.steps,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.text,
          ...(reply.calls.length
            ? {
                tool_calls: reply.calls.map(({ id, name, input }) => ({
                  id,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(input) }
                }))
              }
            : {})
        },
        finish_reason: reply.calls.length ? 'tool_calls' : 'stop'
      }
    ],
    usage
  }
}

function responsesFixture(body, state, chat) {
  const { message } = chat.choices[0]
  const output = message.tool_calls?.map(({ id, function: call }) => ({
    id: 'fc_' + id,
    type: 'function_call',
    call_id: id,
    name: call.name,
    arguments: call.arguments,
    status: 'completed'
  })) ?? [
    {
      id: 'msg_' + state.fixtureId + '_' + state.steps,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: message.content, annotations: [] }]
    }
  ]
  const { prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details } = chat.usage
  return {
    id: 'resp_' + state.fixtureId + '_' + state.steps,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model: body.model,
    status: 'completed',
    output,
    usage: {
      input_tokens: prompt_tokens,
      output_tokens: completion_tokens,
      total_tokens,
      ...(prompt_tokens_details ? { input_tokens_details: prompt_tokens_details } : {})
    }
  }
}

async function streamChatFixture(response, payload, signal, interrupt) {
  const { message, finish_reason } = payload.choices[0]
  const base = {
    id: payload.id,
    object: 'chat.completion.chunk',
    created: payload.created,
    model: payload.model
  }
  const fragment = (delta, finish = null) =>
    'data: ' +
    JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] }) +
    '\n\n'
  const text = message.content ?? ''
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  response.write(fragment({ role: 'assistant', content: text.slice(0, 15) }))
  await pause(1800, undefined, { signal })
  if (interrupt) {
    response.destroy()
    return
  }
  response.write(fragment({ content: text.slice(15) }))
  response.write(fragment({}, finish_reason))
  response.end(
    'data: ' +
      JSON.stringify({ ...base, choices: [], usage: payload.usage }) +
      '\n\ndata: [DONE]\n\n'
  )
}

/**
 * 本地测试专用的 Fake Protocol Server 控制器。
 */
export class FakeProtocolServer {
  constructor() {
    this.lifecycle = new SerialQueue()
    this.toolFixtures = { fetch: fakeToolFetch(), readPage: fakeReadPage }
    /** @type {http.Server | null} */
    this.server = null
    /** @type {Set<import('node:net').Socket>} */
    this.sockets = new Set()
    /** @type {Set<AbortController>} */
    this.inFlight = new Set()
    /** @type {string | null} */
    this.instanceId = null
    /** @type {string | null} */
    this.secret = null
    /** @type {string | null} */
    this.baseUrl = null
    /** @type {Map<string, FakeScenarioSelection>} */
    this.pendingByChat = new Map()
    /** @type {Map<string, FakeScenarioSelection>} */
    this.scenariosByChat = new Map()
    /** @type {Map<string, { instanceId: string, chatId: string, scenarioId: string, remainingErrors: number, fault: object | null, exportedOnce: boolean, emittedBrokenOnce: boolean }>} */
    this.activeRuns = new Map()
  }

  get connectionId() {
    return this.instanceId ? `diag-fake-${this.instanceId}` : null
  }

  /**
   * 获取当前 Fake 服务公开状态（绝不暴露临时凭据）。
   * @returns {import('../../shared/contracts/diagnostics.js').FakeServerStatus} 状态快照。
   */
  getStatus() {
    return {
      available: true,
      running: Boolean(this.server && this.baseUrl),
      baseUrl: this.baseUrl,
      protocol: 'chat-completions',
      connectionId: this.connectionId,
      modelId: this.server ? FAKE_MODEL_ID : null,
      responsesModelId: this.server ? RESPONSES_MODEL_ID : null,
      pendingScenarios: publicScenarios(this.pendingByChat),
      chatScenarios: publicScenarios(this.scenariosByChat)
    }
  }

  /**
   * 启动 Fake 服务，绑定 127.0.0.1 系统分配端口并生成本次实例的临时凭据。
   */
  async start() {
    return this.lifecycle.run('server', () => this.startListening())
  }

  async startListening() {
    if (this.server && this.baseUrl) return this.getStatus()
    this.instanceId = randomUUID().slice(0, 8)
    this.secret = randomBytes(24).toString('base64url')
    const currentInstanceId = this.instanceId
    const currentSecret = this.secret

    const server = http.createServer(async (request, response) => {
      const controller = new AbortController()
      this.inFlight.add(controller)
      const cleanup = () => this.inFlight.delete(controller)
      response.on('close', () => {
        if (!response.writableEnded) controller.abort()
      })

      try {
        if (this.instanceId !== currentInstanceId) {
          response.writeHead(503, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error: { message: 'Fake server instance stopped.' } }))
          return
        }
        const isResponses = request.url === '/v1/responses'
        if (request.method !== 'POST' || (!isResponses && request.url !== '/v1/chat/completions')) {
          response.writeHead(404, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error: { message: 'Not found.' } }))
          return
        }
        const auth = request.headers.authorization ?? ''
        if (!constantTimeEquals(`Bearer ${currentSecret}`, auth)) {
          response.writeHead(401, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error: { message: 'Unauthorized.' } }))
          return
        }

        const runId = String(request.headers['x-dsakiko-diag-run'] ?? '')
        const runState = this.activeRuns.get(runId)
        if (
          !runState ||
          runState.instanceId !== currentInstanceId ||
          isResponses !== (runState.modelId === RESPONSES_MODEL_ID)
        ) {
          response.writeHead(400, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error: { message: 'Unknown or expired diagnostic run.' } }))
          return
        }

        const body = await readJsonBody(request)

        const delayMs = Number(runState.fault?.delayMs ?? 0)
        if (delayMs > 0) await pause(delayMs, undefined, { signal: controller.signal })

        if (controller.signal.aborted || this.instanceId !== currentInstanceId) {
          return
        }

        if (runState.remainingErrors > 0 && runState.fault?.httpStatus) {
          runState.remainingErrors -= 1
          const status = runState.fault.httpStatus
          response.writeHead(status, { 'Content-Type': 'application/json' })
          response.end(
            JSON.stringify({
              error: {
                message: `Fake server simulated HTTP ${status}`,
                type: 'diagnostic_fault'
              }
            })
          )
          return
        }

        const messages = isResponses
          ? (body.input ?? []).map((item) =>
              item.type === 'function_call_output'
                ? { role: 'tool', tool_call_id: item.call_id, content: item.output }
                : item
            )
          : (body.messages ?? [])
        let chat
        if (!body.tools?.length) {
          chat = chatFixture(body, runState, { calls: [], text: '诊断用历史摘要。' })
        } else if (runState.scenarioId === 'format_repair' && !runState.automatic) {
          chat = buildFormatRepairResponse({ ...body, messages }, runState)
          runState.steps += 1
        } else {
          const reply = fixtureStep(body, runState, {
            responses: isResponses,
            speaker: extractSpeakerFromMessages(messages),
            translation: extractTranslationRequested(messages)
          })
          chat = chatFixture(body, runState, reply)
        }
        if (!isResponses && body.stream && runState.scenarioId === 'slow_stream') {
          await streamChatFixture(
            response,
            chat,
            controller.signal,
            runState.fault?.interruptStream
          )
          return
        }
        const payload = isResponses ? responsesFixture(body, runState, chat) : chat
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(payload))
      } catch (error) {
        if (controller.signal.aborted || response.writableEnded) return
        if (response.headersSent) {
          response.destroy()
          return
        }
        const status = error?.problem?.code === 'request_too_large' ? 413 : 400
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: { message: error?.message ?? 'Bad request' } }))
      } finally {
        cleanup()
      }
    })

    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })

    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    this.server = server
    this.baseUrl = `http://127.0.0.1:${address.port}/v1`
    return this.getStatus()
  }

  /**
   * 停止 Fake 服务：撤销临时凭据与连接、清除待执行剧本、中止在途请求并关闭监听。
   */
  async stop() {
    return this.lifecycle.run('server', () => this.stopListening())
  }

  async stopListening() {
    this.instanceId = null
    this.secret = null
    this.baseUrl = null
    this.pendingByChat.clear()
    this.scenariosByChat.clear()
    for (const state of this.activeRuns.values()) state.controller.abort()
    this.activeRuns.clear()
    for (const controller of this.inFlight) {
      controller.abort()
    }
    this.inFlight.clear()
    for (const socket of this.sockets) {
      socket.destroy()
    }
    this.sockets.clear()
    if (!this.server) return this.getStatus()
    const current = this.server
    this.server = null
    await new Promise((resolve) => current.close(() => resolve()))
    return this.getStatus()
  }

  /**
   * 为指定诊断会话设置下一次显式发送的一次性剧本与可选故障配置。
   */
  setPendingScenario(chatId, scenarioId, fault = null) {
    if (!scenarioId) {
      this.requireRunning()
      this.pendingByChat.delete(chatId)
      return this.getStatus()
    }
    this.pendingByChat.set(chatId, this.scenarioSelection(scenarioId, fault))
    return this.getStatus()
  }

  /**
   * 配置会话持续剧本，并返回应绑定的临时连接。
   * @param {string} chatId 诊断会话。
   * @param {string} scenarioId 剧本 ID。
   * @param {import('../../shared/contracts/diagnostics.js').FakeFaultConfig | null} fault 模拟故障。
   * @param {string} connectionId 开始配置时的服务实例。
   * @returns {{connectionId: string, modelId: string}} 供会话绑定的临时连接和模型。
   */
  setChatScenario(chatId, scenarioId, fault, connectionId) {
    this.requireRunning(connectionId)
    this.scenariosByChat.set(chatId, this.scenarioSelection(scenarioId, fault))
    this.pendingByChat.delete(chatId)
    return { connectionId, modelId: modelForScenario(scenarioId) }
  }

  requireRunning(connectionId = this.connectionId) {
    requireValue(
      this.server && this.instanceId && this.connectionId === connectionId,
      'fake_server_stopped',
      'Fake 诊断服务已停止或重新启动，请重新配置剧本。'
    )
  }

  scenarioSelection(scenarioId, fault) {
    this.requireRunning()
    requireValue(
      FAKE_DIAGNOSTIC_SCENARIOS.some((item) => item.id === scenarioId),
      'invalid_diagnostic_scenario',
      '不支持的诊断剧本。'
    )
    const normalizedFault = fault
      ? {
          delayMs:
            typeof fault.delayMs === 'number' && fault.delayMs > 0
              ? Math.min(30000, Math.trunc(fault.delayMs))
              : 0,
          httpStatus: [429, 500].includes(fault.httpStatus) ? fault.httpStatus : null,
          httpErrorCount:
            typeof fault.httpErrorCount === 'number' && fault.httpErrorCount > 0
              ? Math.min(5, Math.trunc(fault.httpErrorCount))
              : 0,
          interruptStream: fault.interruptStream === true,
          compressionThresholdTokens:
            Number.isInteger(fault.compressionThresholdTokens) &&
            fault.compressionThresholdTokens > 0
              ? Math.min(32000, fault.compressionThresholdTokens)
              : null
        }
      : null
    return { scenarioId, fault: normalizedFault }
  }

  /**
   * 清除某会话待执行的一次性剧本。
   */
  clearPendingForChat(chatId) {
    this.pendingByChat.delete(chatId)
  }

  /** @param {string} chatId 删除会话或手动切换模型时清理对应配置。 */
  clearScenariosForChat(chatId) {
    this.clearPendingForChat(chatId)
    this.scenariosByChat.delete(chatId)
  }

  /** @param {string} chatId 会话 ID。 @returns {string | null} 已应用到会话的持续剧本。 */
  chatScenarioId(chatId) {
    return this.scenariosByChat.get(chatId)?.scenarioId ?? null
  }

  /** @param {string} connectionId 选择的临时连接。 @param {string} modelId 所选模拟模型。 @returns {string|null} 当前实例可提供的协议。 */
  connectionProtocol(connectionId, modelId) {
    if (!this.server || !this.baseUrl || connectionId !== this.connectionId) return null
    if (modelId === FAKE_MODEL_ID) return 'chat-completions'
    if (modelId === RESPONSES_MODEL_ID) return 'responses'
    return null
  }

  /**
   * 选取本轮剧本，并绑定到本次运行 ID 与当前服务实例；受理后才消费一次性覆盖。
   * 返回已校验的临时连接快照、禁止重定向的受限传输包装器和本次运行凭据。
   */
  consumeForRun({
    chatId,
    connectionId,
    modelId,
    runId,
    consumePending = true,
    automatic = false,
    origin = null
  }) {
    requireValue(
      this.server && this.instanceId && this.baseUrl && this.secret,
      'fake_server_stopped',
      'Fake 诊断服务已停止，请重新启动并选择新的临时连接。'
    )
    requireValue(
      this.connectionProtocol(connectionId, modelId),
      'fake_connection_expired',
      'Fake 诊断连接已失效，请重新选择当前临时连接。'
    )
    const pending = consumePending ? this.pendingByChat.get(chatId) : null
    const selected = pending ?? (consumePending ? this.scenariosByChat.get(chatId) : null)
    const scenarioId = origin?.scenarioId ?? selected?.scenarioId ?? 'format_repair'
    // 一次性剧本可以用另一种协议；续答沿用这次实际发出请求的模型。
    modelId = origin?.runModelId ?? modelForScenario(scenarioId, modelId)
    const protocol = this.connectionProtocol(connectionId, modelId)
    let fault = selected?.fault ?? null
    if (scenarioId === 'http_error' && !automatic && !fault?.httpStatus)
      fault = { ...fault, httpStatus: 500, httpErrorCount: 1 }
    const expectedOrigin = new URL(this.baseUrl).origin
    const expectedInstance = this.instanceId
    const expectedSecret = this.secret

    const controller = new AbortController()
    this.activeRuns.set(runId, {
      instanceId: expectedInstance,
      chatId,
      scenarioId,
      modelId,
      automatic,
      controller,
      fixtureId: randomUUID().slice(0, 8),
      steps: 0,
      fault,
      remainingErrors: fault?.httpErrorCount ?? 0,
      exportedOnce: false,
      emittedBrokenOnce: false
    })

    const connection = {
      connectionId: this.connectionId,
      connectionName: 'Fake 诊断服务（临时）',
      provider: protocol === 'responses' ? 'responses-compatible' : 'openai-compatible',
      protocol,
      behavior: 'generic',
      baseUrl: this.baseUrl,
      modelId,
      attachmentTransport: 'inline',
      credentialScope: `fake-diag:${expectedInstance}`,
      capabilities: {
        contextTokens: 32000,
        contextSource: 'declared',
        reasoning: { status: 'unsupported', source: 'declared' },
        reasoningEfforts: [],
        images: { status: 'unsupported', source: 'declared' },
        files: { status: 'unsupported', source: 'declared' }
      }
    }

    /** 每次请求前二次校验实例与地址，并禁止 HTTP 重定向到其他地址。 */
    const guardedTransport = async (url, init = {}) => {
      if (this.instanceId !== expectedInstance || !this.server) {
        throw failure('fake_server_stopped', 'Fake 诊断服务已停止，请求已终止。')
      }
      const parsed = new URL(String(url))
      if (parsed.origin !== expectedOrigin) {
        throw failure('fake_connection_mismatch', '拒绝向非当前 Fake 服务实例发送诊断请求。')
      }
      const headers = new Headers(init.headers ?? {})
      headers.set('x-dsakiko-diag-run', runId)
      const response = await fetch(url, { ...init, headers, redirect: 'manual' })
      if (response.status >= 300 && response.status < 400) {
        throw failure('fake_redirect_blocked', 'Fake 诊断请求禁止 HTTP 重定向。')
      }
      return response
    }

    return {
      connection,
      secret: expectedSecret,
      transport: guardedTransport,
      scenarioId,
      streaming: scenarioId === 'slow_stream',
      compressionThresholdTokens: fault?.compressionThresholdTokens ?? null,
      controller,
      accept: () => {
        if (pending && this.pendingByChat.get(chatId) === pending) this.pendingByChat.delete(chatId)
      },
      release: () => {
        this.activeRuns.delete(runId)
      }
    }
  }
}
