import { parseDialogue, correctionPrompt } from './dialogue-output.js'
import { loggedOperation, logFault } from '../core/operation-log.js'
import path from 'node:path'
import { characterContext, dialogueProjection } from './context.js'
import { fileURLToPath } from 'node:url'
import nunjucks from 'nunjucks'
import Ajv from 'ajv'
import {
  controlSections,
  describeControls,
  prepareRuntimeControls,
  sentDigests
} from './runtime-controls.js'
import { firstLineReader } from './first-line.js'
import {
  deepSeekFiltered,
  deepSeekRestriction,
  isDeepSeekRisk,
  nativeRequest
} from './deepseek-chat.js'
import { chatGPTWebActivity, chatGPTWebSearchTool } from './chatgpt-responses.js'
import { deepSeekWebActivity } from '../../shared/server-web.js'
import { generateText, jsonSchema, streamText } from 'ai'
import { createModel, reasoningOptions } from './adapters.js'
import { AttachmentPreparation } from '../remote-files/preparation.js'
import { rejectedRemoteFiles } from '../remote-files/adapter.js'
import { normalizeConnection } from './connections.js'
import { contextBudget } from './context-budget.js'
import {
  responseContent,
  responseOptions,
  restoreReplay,
  saveReplay,
  semanticHistory,
  turnFingerprint
} from './replay.js'
import { uuid, copy, requireValue, failure, problem, fingerprint } from '../core/support.js'
import { extractDiagnosticUsage } from '../diagnostics/usage.js'
import { createDiagnosticTransport } from '../diagnostics/transport.js'

function cleanDialogueContent(content, lines) {
  const text = JSON.stringify({ lines: dialogueProjection(lines) })
  let emitted = false
  return content.flatMap((part) => {
    if (part.type !== 'text') return [part]
    if (emitted) return []
    emitted = true
    return [{ ...part, text }]
  })
}

class PromptTemplateLoader extends nunjucks.FileSystemLoader {
  getSource(name) {
    const source = super.getSource(name)
    // 旧工作区可能仍有 CRLF；在解析模板前统一换行，避免影响块标签和实际发送的提示词。
    if (source) source.src = source.src.replace(/\r\n/g, '\n')
    return source
  }
}

/**
 * @typedef {object} AgentCharacter
 * @property {Array<{id:string,name:string,description:string,styles?:string[]}>} [deliveries] 可选语气。
 * @property {Array<{id:string, name:string, description:string}>} [voiceStyles] 当前形态可选择的声线。
 * @property {string} id 角色 ID。
 * @property {string} formId 当前形态 ID。
 * @property {string} name 跨形态角色名。
 * @property {string} displayName 当前人格名。
 * @property {'character'|'form'} [selfNameMode] 模型自我介绍时使用的名称。
 * @property {Array<{id: string, displayName: string, description: string}>} forms 全部形态的人物资料。
 * @property {'v2' | 'v3' | null} modelVersion 当前模型格式。
 * @property {string} description 角色人设与语气描述。
 * @property {Pick<import('../../shared/contracts/presentation.js').PerformanceCatalog, 'motions' | 'expressions' | 'presets'>} performances 可供模型选择的普通动作、表情与组合参考。
 */

/** @typedef {Pick<AgentCharacter, 'id' | 'modelVersion' | 'performances'>} AgentPerformance */

/** @typedef {Pick<import('../../shared/contracts/conversation.js').CharacterLine, 'id' | 'speakerId' | 'speakerLabel' | 'formId' | 'text' | 'translation' | 'emotion' | 'delivery' | 'voiceStyle' | 'performance'>} ContextLine 用于构建历史上下文的角色台词摘要。 */

/**
 * 用于构建模型提示词的单条上下文消息。
 * @typedef {{ messageId: string } & ({ kind: 'user', source: import('../../shared/contracts/conversation.js').UserMessage['source'], text: string,
 *   attachments: import('../../shared/contracts/conversation.js').Attachment[], unavailableAttachments: string[] }
 *   | { kind: 'assistant', parts: Array<import('../../shared/contracts/conversation.js').ReasoningPart
 *       | import('../../shared/contracts/conversation.js').ToolCallPart | { kind: 'dialogue', lines: ContextLine[] }>, protocol: import('../../shared/contracts/common.js').Metadata }
 *   | { kind: 'tool-result', callId: string, toolName: string, outcome: import('../../shared/contracts/conversation.js').ToolOutcome }
 *   | { kind: 'abstract', text: string })} ContextMessage
 */

/** @typedef {Extract<ContextMessage, { kind: 'user' }>} ContextUserMessage 用户输入消息的上下文结构。 */

/**
 * 用于构建模型上下文的单个对话轮次。
 * @typedef {object} ContextTurn
 * @property {string} turnId 轮次 ID。
 * @property {import('./context.js').CharacterContext | null} [characterContext] 该轮人物资料。
 * @property {import('../../shared/contracts/conversation.js').RuntimeControlsSnapshot} [runtimeControls] 该轮原始控制块。
 * @property {import('../../shared/contracts/settings.js').ScenarioSettings} [scenario] 无手动输入的情景。
 * @property {string | null} [reminder] DeepSeek 用户元信息。
 * @property {ContextMessage[]} messages 该轮次内的有序消息列表。
 */

/** @typedef {Required<Omit<import('../../shared/contracts/settings.js').GenerationOptions, 'connectionId' | 'modelId'>>} ResolvedGenerationOptions 已合并默认值的完整生成配置。 */

/**
 * @typedef {object} GeneratedLine
 * @property {string} id 台词唯一 ID。
 * @property {string} speakerId 发言角色 ID。
 * @property {string} formId 发言角色的形态 ID。
 * @property {string} text 台词正文。
 * @property {string | null} translation 台词翻译。
 * @property {string | null} emotion 情绪标签。
 * @property {string} [delivery] 可选的朗读语气。
 * @property {string} [voiceStyle] 可选的声线。
 * @property {import('../../shared/contracts/presentation.js').PerformanceSelection} performance 模型选择的动作与表情。
 */

/**
 * 单次模型响应的内容增量通知（包含思考过程、工具调用或最终台词）。
 * @typedef {object} ResponseUpdate
 * @property {string} responseId 本次模型响应的唯一 ID（对应 AssistantMessage.id）。
 * @property {Array<import('../../shared/contracts/conversation.js').ReasoningPart
 *   | import('../../shared/contracts/conversation.js').ToolCallPart | { id: string, kind: 'dialogue', lines: GeneratedLine[] }>} appendParts 本次追加到该响应中的内容片段。
 * @property {import('../../shared/contracts/common.js').Metadata} protocol 附加协议元数据。
 */

/**
 * @typedef {object} GenerationRequest
 * @property {string} turnId 当前对话轮次 ID。
 * @property {import('../../shared/contracts/conversation.js').DialogueMode} mode 对话编排模式（单角色聊天或小剧场）。
 * @property {AgentCharacter[]} characters 本轮参与的角色信息列表。
 * @property {{ displayName: string, description: string } | null} userPersona 当前用户对话身份的名称与描述。
 * @property {ContextTurn[]} history 当前轮次之前的历史对话上下文。
 * @property {{ kind: 'message', message: ContextUserMessage } | { kind: 'scenario' }} input 本轮触发输入（用户消息或小剧场情景指令）。
 * @property {import('../../shared/contracts/settings.js').ScenarioSettings | null} scenario 小剧场情景设定。
 * @property {ResolvedGenerationOptions} options 本轮使用的生成参数配置。
 * @property {import('../../shared/contracts/models.js').ResolvedModelConnection} connection 本轮使用的模型连接与能力快照。
 * @property {string[] | null} [workspaceFiles] 向模型说明的当前工作文件列表。
 * @property {string[]} supplementalContext 额外补充到本轮控制消息中的背景知识列表。
 * @property {import('../../shared/contracts/tools.js').AgentTool[]} tools 本轮允许模型调用的工具列表。
 * @property {import('../../shared/contracts/tools.js').ToolDefinition[]} [toolDefinitions] 固定能力目录；声明存在不代表本轮获准执行。
 * @property {boolean} [chatgptWebSearch] 本轮选择 ChatGPT 订阅的原生搜索。
 * @property {import('../../shared/contracts/conversation.js').RuntimeControlsSnapshot} [runtimeControls] 受理时冻结的本轮控制块。
 */

/**
 * 生成过程中的事件接收器，用于按顺序保存模型响应片段和工具执行结果。
 * @typedef {object} GenerationObserver
 * @property {(line: object) => void} [onFirstLine] 提前准备首句语音。
 * @property {() => void} [discardFirstLine] 放弃本次尝试的临时首句。
 * @property {(update: ResponseUpdate) => Promise<void>} onResponse 接收模型输出的思考过程、工具调用或台词。
 * @property {(result: import('../../shared/contracts/conversation.js').ToolResultMessage) => Promise<void>} onToolResult 接收单次工具调用的执行结果。
 * @property {() => Promise<AgentPerformance[]>} [readPerformanceCapabilities] 在下一次请求前读取变更后的服装能力。
 */

/**
 * @typedef {object} TokenUsage
 * @property {number | null} inputTokens 输入 Token 消耗量（服务商未返回时为 null）。
 * @property {number | null} outputTokens 输出 Token 消耗量。
 * @property {number | null} reasoningTokens 推理思考 Token 消耗量。
 */

/**
 * @typedef {object} ContextInspection
 * @property {number | null} estimatedInputTokens 预估的输入 Token 数量（包含附件等无法估算内容时为 null）。
 * @property {number} reservedOutputTokens 为模型输出预留的 Token 预算。
 * @property {number | null} modelLimit 模型支持的最大上下文 Token 上限。
 * @property {number} effectiveBudget 模型已知窗口或未知时的应用兜底预算。
 * @property {number} thresholdTokens 本轮有效摘要阈值。
 * @property {string | null} limitSource 上下文上限数值的来源说明。
 * @property {'fits' | 'over-budget' | 'unknown'} fit 当前上下文是否能装入预算范围。
 * @property {{ enabled: boolean, abstractMessageId: string | null, retainedTurns: number }} compression 当前的上下文压缩配置状态。
 * @property {TokenUsage | null} lastUsage 最近一次实际请求的 Token 消耗记录。
 * @property {import('../../shared/contracts/common.js').Problem[]} problems 检查过程中发现的问题列表。
 * @property {Array<{assetId: string, transport: string, reason: string}>} attachmentDecisions 附件传送选择，不包含厂商引用或凭据。
 */

/**
 * @typedef {object} CompressionRequest
 * @property {ContextTurn[]} history 待压缩的历史轮次与旧摘要列表。
 * @property {ResolvedGenerationOptions} options 生成参数配置。
 * @property {import('../../shared/contracts/models.js').ResolvedModelConnection} connection 模型连接快照。
 */

/** @typedef {Omit<GenerationRequest, 'turnId' | 'input'> & { input: GenerationRequest['input'] | null }} ContextInspectionRequest 上下文预算预览请求参数（input 为 null 时仅检查已有历史与配置）。 */

/**
 * LLM 生成与工具调用模块，负责渲染提示词模板、驱动模型多步工具调用循环、校验输出格式以及生成历史摘要。
 */
export class Agent {
  /**
   * 创建一个 Agent 实例。
   * @param {object} options 创建选项。
   * @param {(scope: string) => string} options.credential 根据临时凭据作用域 ID 获取 API 密钥的函数。
   * @param {typeof generateText} [options.generate] 底层文本生成函数（默认使用 AI SDK 的 generateText，测试时可替换）。
   * @param {typeof fetch} [options.fetch] 可替换的 HTTP 传输，用于协议离线验证。
   * @param {import('../resources/interface.js').MediaAssets} options.assets 媒体资源管理器，用于读取内联发送的图片和文件附件。
   * @param {import('../remote-files/interface.js').RemoteFiles} [options.remoteFiles] 后端远端文件管理。
   * @param {string} [options.templateDirectory] Nunjucks 提示词模板所在的目录路径。
   */
  constructor({
    credential,
    generate = generateText,
    fetch: transport = fetch,
    assets,
    remoteFiles,
    templateDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompts/templates')
  }) {
    this.credential = credential
    this.assets = assets
    this.transport = transport
    this.attachments = new AttachmentPreparation({ assets, remoteFiles, credential, transport })
    this.canStream = generate === generateText
    this.generate = async (options, connection, operation = generate) => {
      try {
        const result = await loggedOperation('backend', 'model.request', () => operation(options), {
          notify: false
        })
        const unsupported = result.warnings?.find(
          (warning) =>
            warning.type !== 'deprecated' &&
            /reasoning|thinking|signature|tool|image|file/i.test(
              `${warning.feature ?? ''} ${warning.message ?? ''}`
            )
        )
        requireValue(
          !unsupported,
          'unsupported_model_option',
          '当前 SDK 或模型不能完整处理所选推理、工具或附件能力。'
        )
        return result
      } catch (error) {
        if (options.abortSignal?.aborted) {
          if (options.abortSignal.reason?.name === 'TimeoutError')
            throw failure('timeout', '模型请求超时。', true)
          throw new DOMException('请求已取消', 'AbortError')
        }
        const cause = error.lastError ?? error
        if (isDeepSeekRisk(connection, cause)) throw deepSeekRestriction('content_exists_risk')
        const remoteRejection = rejectedRemoteFiles(cause)
        if (remoteRejection) {
          const rejected = failure(
            'remote_file_rejected',
            '模型拒绝了远端附件引用，请重试生成。',
            true
          )
          rejected.remoteRejection = remoteRejection
          throw rejected
        }
        // SDK 会把自定义传输的流中断、订阅额度异常包在 cause 内。
        if (cause.cause?.problem) throw cause.cause
        const code = cause.data?.error?.code
        if (code === 'subscription_sharing_usage_limit_exceeded')
          throw failure(
            'quota_exhausted',
            '此 ChatGPT 注册的可用额度已耗尽，请查看订阅用量或切换连接。'
          )
        if (code === 'subscription_sharing_usage_unavailable')
          throw failure('quota_unavailable', '此 ChatGPT 注册暂时无法使用订阅额度。')
        const status = cause.statusCode
        if (status === 401 || status === 403) throw failure('authentication', '模型连接鉴权失败。')
        if (cause.data?.error?.code === 'insufficient_quota')
          throw failure('quota_exhausted', '选择模型的余额不足，请充值。')
        if (status === 429) throw failure('rate_limit', '模型服务限流。', true)
        if (status >= 500) throw failure('provider_unavailable', '模型服务暂时不可用。', true)
        if (cause.problem) throw cause
        throw failure('model_request_failed', '模型请求失败，请检查连接与输入能力。')
      }
    }
    this.templates = new nunjucks.Environment(
      new PromptTemplateLoader(templateDirectory, { watch: false, noCache: false }),
      { autoescape: false, throwOnUndefined: true, trimBlocks: true, lstripBlocks: true }
    )
    this.validator = new Ajv({ allErrors: true, strict: false })
    for (const name of [
      'system.njk',
      'output.njk',
      'scenario.njk',
      'summary.njk',
      'character-context.njk',
      'runtime-controls.njk',
      'performance-update.njk'
    ])
      this.templates.getTemplate(name, true)
  }

  /**
   * 根据解析后的模型连接快照创建对应的 AI SDK 模型实例。
   * @param {import('../../shared/contracts/models.js').ResolvedModelConnection} connection 已解析的模型连接快照。
   * @returns {import('ai').LanguageModel} AI SDK 语言模型实例。
   */
  model(connection, reasoning, transport = this.transport, secretOverride = null, onText) {
    return createModel(
      connection,
      secretOverride ?? this.credential(connection.credentialScope),
      reasoning,
      transport,
      onText
    )
  }

  /**
   * 按对话模式渲染系统提示词。
   * @param {Pick<GenerationRequest, 'mode'>} request 对话编排模式。
   * @returns {string} 对应模式的系统提示词。
   */
  system({ mode }) {
    return this.templates.render('system.njk', { mode })
  }

  /** 根据可见历史冻结配置差分及其协议位置。 */
  runtimeControls(request) {
    return prepareRuntimeControls(this.templates, request)
  }

  /** 按轮初相同的配置项生成演出更新，使下一轮可以继承实际回放的目录和示例。 */
  refreshPerformance(request, latest) {
    if (!latest.length) return
    const changed = latest.filter((update) => {
      const character = request.characters.find((item) => item.id === update.id)
      return (
        character &&
        (character.modelVersion !== update.modelVersion ||
          fingerprint(character.performances) !== fingerprint(update.performances))
      )
    })
    if (!changed.length) return
    const before = sentDigests(controlSections(this.templates, request))
    request.characters = request.characters.map((character) => ({
      ...character,
      ...changed.find((item) => item.id === character.id)
    }))
    const sections = controlSections(this.templates, request).filter(
      ({ key, digest }) => before[key] !== digest
    )
    if (!sections.length) return
    return {
      text: this.templates
        .render('performance-update.njk', {
          sections: sections.map((item) => item.text).join('\n')
        })
        .trim(),
      sent: sentDigests(sections)
    }
  }

  /**
   * 将请求中的历史轮次与当前输入转换为 AI SDK 所需的消息数组。
   */
  async messages(request, inspect = false, signal) {
    const messages = []
    const currentContext = characterContext(request)
    const appendInput = (content, controls, reminder) => {
      if (controls?.text && controls.placement === 'input')
        content = Array.isArray(content)
          ? [...content, { type: 'text', text: controls.text }]
          : content + '\n\n' + controls.text
      messages.push({ role: 'user', content, ...(reminder && { nativeMetadata: { reminder } }) })
      if (controls?.text && controls.placement === 'separate')
        messages.push({ role: 'user', content: controls.text })
    }
    let previousContext = null
    function sameContext(left, right) {
      return JSON.stringify(left) === JSON.stringify(right)
    }
    const appendContext = (context) => {
      if (sameContext(previousContext, context)) return
      const switchedIds = []
      for (const character of context.characters) {
        const previous = previousContext?.characters.find((item) => item.id === character.id)
        // 只有两轮都记录了明确的人格，才有依据向模型说明发生了切换。
        if (
          previous?.forms.length === 1 &&
          character.forms.length === 1 &&
          previous.forms[0].id !== character.forms[0].id
        )
          switchedIds.push(character.id)
      }
      messages.push({
        role: 'user',
        content: this.templates.render('character-context.njk', {
          ...context,
          switchedIds,
          replacesPrevious: previousContext !== null
        })
      })
      previousContext = context
    }
    for (const [turnIndex, turn] of request.history.entries()) {
      // Python 导入的开头可能没有人物快照，当前选择只能从本轮输入开始生效。
      const context = turn.characterContext ?? previousContext
      const contextFingerprint = turnFingerprint(
        request.history.slice(0, turnIndex),
        context,
        turn.messages.find((message) => message.kind === 'user') ?? null,
        turn.runtimeControls
      )
      if (turn.characterContext) appendContext(context)
      const reminder = request.deepseek ? turn.reminder : null
      if (turn.scenario && (turn.runtimeControls || reminder))
        appendInput(
          await this.scenarioContent(turn.scenario, request, inspect, signal),
          turn.runtimeControls,
          reminder
        )
      for (const message of turn.messages) {
        if (message.kind === 'abstract')
          messages.push({ role: 'user', content: '历史累计摘要：' + message.text })
        if (message.kind === 'user')
          appendInput(
            await this.userContent(message, request, inspect, signal),
            turn.runtimeControls,
            reminder
          )
        if (message.kind === 'assistant') {
          const replay = restoreReplay(message, request.connection, contextFingerprint)
          if (replay !== null) {
            for (const content of message.protocol.promptAdditions ?? [])
              messages.push({ role: 'user', content })
            if (replay.length)
              messages.push({
                role: 'assistant',
                content: replay,
                ...(request.deepseek
                  ? { nativeMetadata: message.protocol.providerOptions?.deepseek }
                  : {}),
                providerOptions: responseOptions({
                  providerMetadata: {
                    openaiCompatible: {
                      reasoningDetails:
                        message.protocol.providerOptions?.openaiCompatible?.reasoning_details
                    }
                  }
                })
              })
            continue
          }
          const content = []
          for (const part of message.parts) {
            // 旧存档只含明文推理；有来源的回传材料失效后不跨模型转发签名或推理。
            if (
              part.kind === 'reasoning' &&
              !message.protocol?.origin &&
              normalizeConnection(request.connection).protocol === 'chat-completions'
            )
              content.push({ type: 'reasoning', text: part.text })
            if (part.kind === 'dialogue')
              content.push({
                type: 'text',
                text: JSON.stringify({
                  lines: dialogueProjection(part.lines, context ?? currentContext)
                })
              })
            if (part.kind === 'tool-call')
              content.push({
                type: 'tool-call',
                toolCallId: part.callId,
                toolName: part.toolName,
                input: part.arguments
              })
          }
          if (content.length) messages.push({ role: 'assistant', content })
        }
        if (message.kind === 'tool-result')
          messages.push({
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: message.callId,
                toolName: message.toolName,
                output: { type: 'json', value: message.outcome }
              }
            ]
          })
      }
    }
    appendContext(currentContext)
    const controls = request.runtimeControls ?? this.runtimeControls(request)
    if (request.input?.kind === 'message')
      appendInput(
        await this.userContent(request.input.message, request, inspect, signal),
        controls,
        request.deepseek?.reminder
      )
    else if (request.input?.kind === 'scenario')
      appendInput(
        await this.scenarioContent(request.scenario, request, inspect, signal),
        controls,
        request.deepseek?.reminder
      )
    else if (controls.text) messages.push({ role: 'user', content: controls.text })
    return messages
  }

  /** 情景轮次同样是一条用户消息，历史回传取当时的参考图片和情境。 */
  async scenarioContent(scenario, request, inspect, signal) {
    const text = ['请按当前情景开始角色对话。', scenario?.situation].filter(Boolean).join('\n')
    const attachments = (scenario?.referenceFiles ?? []).filter((file) =>
      file.mediaType?.startsWith('image/')
    )
    if (!attachments.length) return text
    return this.userContent(
      { kind: 'user', text, attachments, unavailableAttachments: [] },
      request,
      inspect,
      signal
    )
  }

  /**
   * 组装单条用户消息的文本与附件内容，并校验当前模型连接是否支持相应类型的附件输入。
   */
  async userContent(message, request, inspect, signal) {
    return this.attachments.content(message, request, inspect, signal)
  }

  /**
   * 将请求中的生成选项转换为 AI SDK 调用参数。
   */
  parameters(request, signal, transport, onText) {
    const options = request.options
    requireValue(Number.isInteger(options.timeoutMs) && options.timeoutMs > 0)
    const signals = [AbortSignal.timeout(options.timeoutMs)]
    if (signal) signals.push(signal)
    const providerOptions = reasoningOptions(request.connection, options.reasoning)
    const protocol = normalizeConnection(request.connection).protocol
    const fixedSampling =
      options.reasoning.enabled &&
      (['responses', 'anthropic-messages'].includes(protocol) ||
        ['deepseek', 'openai'].includes(request.connection.provider))
    return {
      model: this.model(
        request.connection,
        options.reasoning,
        transport ?? request.transport ?? this.transport,
        request.secretOverride ?? null,
        onText
      ),
      providerOptions,
      maxOutputTokens: contextBudget(request).reservedOutputTokens,
      // 原生推理模型自行控制采样，不发送它们明确不接受的采样参数。
      ...(!fixedSampling ? { temperature: options.temperature, topP: options.topP } : {}),
      // 订阅流可能在计入用量后才报告失败；认证过期的单次恢复由传输层处理。
      maxRetries: request.connection.provider === 'chatgpt' ? 0 : options.limits.maxRequestRetries,
      abortSignal: AbortSignal.any(signals)
    }
  }

  /**
   * 解析并校验模型输出的 JSON 台词结构，确保发言角色、形态、动作和表情均在本轮允许的范围内。
   */
  lines(text, request) {
    const { lines } = parseDialogue(text, request)
    requireValue(lines, 'invalid_output', '模型返回了无法解析的内容，请尝试重新生成')
    return lines
  }

  /** 有语音的轮次允许提前准备一条完整台词，保存和工具执行统一等待最终响应。 */
  async generateDialogue(request, observer, signal, stepTransport, input) {
    let toolStarted = false
    const makeReader = () =>
      firstLineReader(
        observer.onFirstLine &&
          ((object) => {
            try {
              const result = parseDialogue('{"lines":[' + object + ']}', request)
              const line = result.lines?.[0] ?? result.preview
              if (line && !toolStarted) observer.onFirstLine(line)
            } catch {
              // 首句只用于提前合成，完整输出仍按原有规则校验和修复。
            }
          })
      )
    let readText = makeReader()
    const parameters = { ...this.parameters(request, signal, stepTransport, readText), ...input }
    // 部分扩展字段仅在完整响应中提供，保留标题、联网记录和签名的原始交接方式。
    const provider = request.connection.provider
    const needsFullMessage =
      request.deepseek?.title ||
      request.deepseek?.native.length ||
      (normalizeConnection(request.connection).protocol === 'chat-completions' &&
        !['deepseek', 'openai'].includes(provider) &&
        request.options.reasoning.enabled &&
        request.connection.capabilities?.reasoning?.status !== 'unsupported')
    const streamForSpeech =
      this.canStream && observer.onFirstLine && provider !== 'chatgpt' && !needsFullMessage
    if (!(request.streaming ?? streamForSpeech))
      return this.generate(parameters, request.connection)
    // SDK 保留最终响应和工具协议，文本增量只交给临时首句。
    let streamError
    let fullResponse
    const optionalStream = !request.streaming
    const transport = stepTransport ?? request.transport ?? this.transport
    let attempted = false
    const fetchStream = async (url, init) => {
      if (attempted) {
        observer.discardFirstLine?.()
        readText = makeReader()
        toolStarted = false
      }
      attempted = true
      streamError = undefined
      fullResponse = undefined
      const reply = await transport(url, init)
      // 有些兼容端点会忽略 stream 并交付完整 JSON，交回原解码器，避免重复请求。
      if (reply.ok && reply.headers.get('content-type')?.includes('application/json')) {
        fullResponse = reply
        return new Response('data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
      }
      return reply
    }
    const streamModel = optionalStream
      ? this.model(
          request.connection,
          request.options.reasoning,
          fetchStream,
          request.secretOverride
        )
      : parameters.model
    const response = await this.generate(parameters, request.connection, async (options) => {
      const stream = streamText({
        ...options,
        model: streamModel,
        onChunk({ chunk }) {
          if (chunk.type === 'text-delta') readText(chunk.text)
          if (chunk.type === 'tool-input-start' || chunk.type === 'tool-call') {
            toolStarted = true
            observer.discardFirstLine?.()
          }
        },
        onError({ error }) {
          streamError = error
        }
      })
      let step
      try {
        step = await stream.finalStep
        if (streamError) throw streamError
      } catch (error) {
        options.abortSignal.throwIfAborted()
        const reason = streamError ?? error
        if (!fullResponse) {
          if (isDeepSeekRisk(request.connection, reason)) throw reason
          // 只有服务端明确拒绝流式参数时才允许改为普通生成，断流不会重复计费。
          if (
            optionalStream &&
            [400, 422, 501].includes(reason.statusCode) &&
            /(?:stream.*(?:unsupported|not supported)|(?:unsupported|does not support).*stream)/i.test(
              reason.message
            )
          )
            return generateText(options)
          logFault(reason, { operation: 'model.stream' })
          if (request.streaming && !reason?.problem)
            throw failure('model_stream_failed', '模型流在完整返回台词前结束。', true)
          throw reason
        }
      }
      if (!fullResponse) return step
      const model = this.model(
        request.connection,
        request.options.reasoning,
        async () => fullResponse,
        request.secretOverride
      )
      return generateText({ ...options, model, maxRetries: 0 })
    })
    signal?.throwIfAborted()
    requireValue(response, 'empty_response', '模型流未返回完整响应。')
    return response
  }

  /**
   * 执行一轮完整的模型生成与工具调用循环，并通过 observer 逐步回调产出的思考、工具调用及角色台词。
   * @param {GenerationRequest} request 本轮生成的完整输入与配置参数。
   * @param {GenerationObserver} observer 按顺序接收响应片段和工具结果的回调对象。
   * @param {AbortSignal} [signal] 控制本轮生成的取消信号。
   * @returns {Promise<{ status: 'completed' | 'cancelled', usage: TokenUsage | null }>} 生成循环的完成状态与最近一次模型请求的 Token 消耗。
   */
  async run(request, observer, signal) {
    // 冻结轮次配置，演出能力仅在请求之间通过观察器显式刷新。
    const fixed = {
      ...copy({
        ...request,
        tools: [],
        diagnostics: undefined,
        transport: undefined,
        secretOverride: undefined
      }),
      tools: request.tools.map((tool) => ({ ...tool })),
      diagnostics: request.diagnostics ?? null,
      transport: request.transport ?? null,
      secretOverride: request.secretOverride ?? null
    }
    this.attachments.transfer(request, fixed)
    const execute = async () => {
      try {
        const result = await this.runPrepared(fixed, observer, signal)
        return { ...result, attachmentDecisions: await this.attachments.diagnostics(fixed) }
      } catch (error) {
        await this.attachments
          .invalidateRejected(fixed, error)
          .catch((failure) => this.assets.reportMaintenance?.(failure))
        throw error
      }
    }
    // 资源随实际执行结束释放，避免上层取消等待后删除仍在使用的文件。
    return this.assets.using
      ? this.assets.using({ history: fixed.history, input: fixed.input }, execute)
      : execute()
  }

  /** 已冻结请求的执行过程；上传只在此阶段发生。 */
  async runPrepared(request, observer, signal) {
    request.runtimeControls ??= this.runtimeControls(request)
    const inspection = await this.inspectContext(request)
    requireValue(inspection.fit !== 'over-budget', 'context_over_budget')
    const uploadSignals = [AbortSignal.timeout(request.options.timeoutMs)]
    if (signal) uploadSignals.push(signal)
    const uploadSignal = AbortSignal.any(uploadSignals)
    let messages
    try {
      messages = await this.messages(request, false, uploadSignal)
    } catch (error) {
      if (!signal?.aborted && uploadSignal.aborted && uploadSignal.reason?.name === 'TimeoutError')
        throw failure('timeout', '附件准备超时，本地附件已保留。', true)
      throw error
    }
    const system = this.system(request)
    const contextFingerprint = turnFingerprint(
      request.history,
      characterContext(request),
      request.input.kind === 'message' ? request.input.message : null,
      request.runtimeControls
    )
    const tools = Object.fromEntries(
      (request.toolDefinitions ?? request.tools).map((tool) => [
        tool.name,
        { description: tool.description, inputSchema: jsonSchema(tool.parametersSchema) }
      ])
    )
    if (request.chatgptWebSearch) tools.web_search = chatGPTWebSearchTool
    let pendingTranslation = null
    let repairs = 0
    let usage = null
    let nextPhase = 'generation'
    let promptAdditions = []
    const appendPromptAddition = (content) => {
      messages.push({ role: 'user', content })
      promptAdditions.push(content)
    }
    const callIds = new Set()
    const normalizedConn = normalizeConnection(request.connection)
    const declaredToolNames = (request.toolDefinitions ?? request.tools).map((tool) => tool.name)
    const allowedToolNames = request.tools.map((tool) => tool.name)
    const toolDeclarations = request.diagnostics?.captureEnabled
      ? (request.toolDefinitions ?? request.tools).map(
          ({ name, description, parametersSchema }) => ({
            name,
            description,
            parametersSchema
          })
        )
      : null
    for (let step = 0; step < request.options.limits.maxSteps; step += 1) {
      signal?.throwIfAborted()
      const stepPhase = nextPhase
      const draft = pendingTranslation
      pendingTranslation = null
      // 补译只处理已有台词，临时撤下本地与服务端工具。下一步仍使用原始配置。
      const stepRequest = draft
        ? {
            ...request,
            tools: [],
            toolDefinitions: [],
            chatgptWebSearch: false,
            deepseek: request.deepseek && { ...request.deepseek, native: [], title: false }
          }
        : request
      const repairKind = draft ? '补译' : stepPhase === 'format-repair' ? '完整重写' : '生成'
      let performanceControls
      if (observer.readPerformanceCapabilities) {
        const latest = await observer.readPerformanceCapabilities()
        signal?.throwIfAborted()
        const update = this.refreshPerformance(request, latest)
        if (update) {
          appendPromptAddition(update.text)
          performanceControls = update.sent
        }
      }
      // 将新增工具结果及规则计入本次预算，保留已发送的历史前缀。
      const current = await this.inspectContext(stepRequest, messages)
      requireValue(
        current.fit !== 'over-budget',
        'context_over_budget',
        '本轮新增工具结果或修复消息超出上下文预算，已执行记录已保留。'
      )
      const baseTransport = request.transport ?? this.transport ?? fetch
      const diagCollector = request.diagnostics
        ? createDiagnosticTransport(baseTransport, Boolean(request.diagnostics.captureEnabled))
        : null
      const wire = stepRequest.deepseek
        ? nativeRequest(messages, stepRequest.deepseek, diagCollector?.fetch ?? baseTransport)
        : { messages }
      const stepTransport = wire.transport ?? diagCollector?.fetch ?? request.transport ?? undefined
      const stepStartedAt = Date.now()
      const requestSecret =
        request.secretOverride ??
        (request.connection?.credentialScope
          ? (() => {
              try {
                return this.credential(request.connection.credentialScope)
              } catch {
                return null
              }
            })()
          : null)

      const runtimeControls =
        request.diagnostics && describeControls(request.runtimeControls, performanceControls)
      let response
      try {
        response = await this.generateDialogue(
          stepRequest,
          draft ? {} : observer,
          signal,
          stepTransport,
          {
            system,
            messages: wire.messages,
            ...(request.deepseek ? { include: { responseBody: true } } : {}),
            tools: draft ? {} : tools
          }
        )
      } catch (error) {
        observer.discardFirstLine?.()
        if (request.diagnostics?.recordStep) {
          const isCancelled = Boolean(signal?.aborted) || error?.name === 'AbortError'
          const stepUsage = extractDiagnosticUsage({
            response: null,
            rawBody: diagCollector?.finish() ?? null,
            protocol: normalizedConn.protocol,
            provider: normalizedConn.provider
          })
          request.diagnostics.recordStep({
            phase: stepPhase,
            safetySignal: error.safetySignal,
            httpStatus: diagCollector?.attempts.at(-1)?.status,
            dialogue: {
              mode: repairKind,
              result:
                error?.problem?.code === 'deepseek_content_filter'
                  ? 'DeepSeek 服务端限制'
                  : '请求中断',
              issues: [],
              fixes: []
            },
            runtimeControls,
            status: isCancelled ? 'cancelled' : 'failed',
            attempts: diagCollector?.attempts.length ?? 1,
            durationMs: Date.now() - stepStartedAt,
            usage: stepUsage,
            secrets: requestSecret ? [requestSecret] : [],
            snapshot: request.diagnostics.captureEnabled
              ? {
                  overview: {
                    connectionName:
                      request.connection.connectionName ?? request.connection.connectionId,
                    modelId: request.connection.modelId,
                    protocol: normalizedConn.protocol,
                    reasoning: request.options.reasoning,
                    declaredTools: draft ? [] : declaredToolNames,
                    allowedTools: draft ? [] : allowedToolNames,
                    worldbookHits: request.supplementalContext ?? [],
                    runtimeControls,
                    contextInspection: {
                      estimatedInputTokens: current.estimatedInputTokens,
                      effectiveBudget: current.effectiveBudget,
                      fit: current.fit
                    },
                    usage: stepUsage,
                    error: error?.problem?.code ?? error?.name ?? 'unknown_error'
                  },
                  prompt: {
                    system,
                    messages: wire.messages,
                    toolDeclarations: draft ? [] : toolDeclarations
                  },
                  outbound: {
                    attempts: diagCollector?.attempts ?? [],
                    responseSummary: {
                      error: error?.problem?.message ?? error?.message ?? '请求失败'
                    }
                  }
                }
              : null
          })
        }
        throw error
      }

      const stepUsage = extractDiagnosticUsage({
        response,
        rawBody: diagCollector?.finish() ?? response.response?.body ?? null,
        protocol: normalizedConn.protocol,
        provider: normalizedConn.provider
      })
      usage = {
        inputTokens: stepUsage.inputTokens,
        outputTokens: stepUsage.outputTokens,
        reasoningTokens: stepUsage.reasoningTokens
      }
      const responseId = uuid()
      // 补译与受限响应都不能执行工具。兼容端点可能无视空工具列表，SDK 也可能将调用转为 tool-error。
      const filtered = deepSeekFiltered(normalizedConn, response)
      const unexpectedCall =
        (draft || filtered) &&
        (response.content?.some((part) => part.type.startsWith('tool-')) ||
          response.toolCalls?.length)
      const content = unexpectedCall ? [] : responseContent(response, stepRequest.chatgptWebSearch)
      const messageOptions = responseOptions(response)
      const reasoningText = content
        .filter((part) => part.type === 'reasoning')
        .map((part) => part.text)
        .join('')
      const raw =
        request.deepseek &&
        (response.response?.body?.choices?.[0]?.message ??
          (reasoningText && { reasoning_content: reasoningText }))
      const title = request.deepseek?.title && raw?.title?.trim()
      if (title) request.deepseek.title = false
      if (raw) {
        const fields = Object.fromEntries(
          ['server_tool_calls', 'reasoning_content', 'annotations']
            .filter((key) => raw[key] != null)
            .map((key) => [key, raw[key]])
        )
        if (Object.keys(fields).length) messageOptions.deepseek = fields
      }
      const calls = content.filter((part) => part.type === 'tool-call')
      const text = content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
      // 工具步骤的文字可能是调用说明，不能当作最终台词。空补译也要进入完整纠正。
      const parsed =
        !calls.length && (text.trim() || draft)
          ? parseDialogue(
              unexpectedCall ? '' : text,
              request,
              draft,
              filtered || response.finishReason === 'length'
            )
          : null
      const lines = parsed?.lines
      // 已完整收到的台词照常提交。受限响应不能靠补括号、补译或下一次请求拼成完整台词。
      const restricted = filtered && !lines
      const canRepair =
        !restricted &&
        repairs < request.options.limits.maxFormatRepairs &&
        step + 1 < request.options.limits.maxSteps
      if (parsed?.draft && !repairs && canRepair) pendingTranslation = parsed.draft
      let dialogue
      if (restricted) {
        dialogue = {
          mode: repairKind,
          result: 'DeepSeek 服务端限制',
          fixes: [],
          issues: parsed?.issues ?? []
        }
      } else if (parsed) {
        const { fixes, issues } = parsed
        let result = fixes.length ? '本地修复成功' : '校验通过'
        if (!lines) result = canRepair ? '需要纠正' : '纠正失败'
        dialogue = { mode: repairKind, result, fixes, issues }
      }
      if (request.diagnostics?.recordStep) {
        request.diagnostics.recordStep({
          phase: stepPhase,
          // 完整台词仍可交给演出，服务端结束标记独立于本地校验结果。
          safetySignal: filtered ? 'content_filter' : null,
          httpStatus: diagCollector?.attempts.at(-1)?.status,
          ...(dialogue && { dialogue }),
          runtimeControls,
          status: restricted ? 'failed' : 'completed',
          attempts: diagCollector?.attempts.length ?? 1,
          durationMs: Date.now() - stepStartedAt,
          usage: stepUsage,
          secrets: requestSecret ? [requestSecret] : [],
          snapshot: request.diagnostics.captureEnabled
            ? {
                overview: {
                  connectionName:
                    request.connection.connectionName ?? request.connection.connectionId,
                  modelId: request.connection.modelId,
                  protocol: normalizedConn.protocol,
                  reasoning: request.options.reasoning,
                  declaredTools: draft ? [] : declaredToolNames,
                  allowedTools: draft ? [] : allowedToolNames,
                  worldbookHits: request.supplementalContext ?? [],
                  runtimeControls,
                  contextInspection: {
                    estimatedInputTokens: current.estimatedInputTokens,
                    effectiveBudget: current.effectiveBudget,
                    fit: current.fit
                  },
                  usage: stepUsage,
                  dialogue
                },
                prompt: {
                  system,
                  messages: wire.messages,
                  toolDeclarations: draft ? [] : toolDeclarations
                },
                outbound: {
                  attempts: diagCollector?.attempts ?? [],
                  responseSummary: {
                    finishReason: response.finishReason ?? null,
                    warnings: (response.warnings ?? []).slice(0, 10),
                    usage: stepUsage,
                    toolCalls: calls.map((call) => ({
                      callId: call.toolCallId,
                      toolName: call.toolName
                    }))
                  }
                }
              }
            : null
        })
      }
      if (!lines && !pendingTranslation) observer.discardFirstLine?.()
      if (restricted) throw deepSeekRestriction('content_filter')
      const parts = []
      let dialogueAdded = false
      for (const part of content) {
        if (part.type === 'reasoning')
          parts.push({ id: uuid(), kind: 'reasoning', text: part.text, protocol: {} })
        if (part.type === 'tool-call') {
          requireValue(!callIds.has(part.toolCallId), 'duplicate_tool_call')
          callIds.add(part.toolCallId)
          parts.push({
            id: uuid(),
            kind: 'tool-call',
            callId: part.toolCallId,
            toolName: part.toolName,
            arguments: copy(part.input),
            protocol: {}
          })
        }
        if (part.type === 'text' && lines && !dialogueAdded) {
          parts.push({ id: uuid(), kind: 'dialogue', lines })
          dialogueAdded = true
        }
      }
      // 为什么在真正执行工具前先把 tool-call 记录通知给 observer 保存：
      // 若工具执行中途进程崩溃或被用户取消，对话存档中必须先有对应的 tool-call 记录，后续才能为其补记中断状态并保持历史可追溯。
      const web = request.chatgptWebSearch
        ? chatGPTWebActivity(response, dialogueAdded)
        : deepSeekWebActivity(messageOptions.deepseek)
      // 本地修复只改下一轮回放的文本。发生过纠正时，按真实协议顺序保留全部步骤。
      const replayContent =
        !repairs && lines && parsed.fixes.length ? cleanDialogueContent(content, lines) : content
      await observer.onResponse({
        responseId,
        title,
        appendParts: parts,
        protocol: {
          ...saveReplay(
            request.connection,
            replayContent,
            parts,
            contextFingerprint,
            messageOptions
          ),
          ...(stepPhase === 'format-repair' && { formatRepair: true }),
          ...(promptAdditions.length && { promptAdditions }),
          ...(performanceControls && { performanceControls }),
          ...(web.calls.length || web.citations.length ? { serverWeb: web } : {})
        }
      })
      promptAdditions = []
      // 同一响应只回传一次；保留工具前的文字、空推理签名和原始块顺序。
      if (content.length)
        messages.push({
          role: 'assistant',
          content,
          providerOptions: messageOptions,
          nativeMetadata: messageOptions.deepseek
        })
      if (calls.length) {
        const results = []
        for (const call of calls) {
          const tool = request.tools.find((item) => item.name === call.toolName)
          let outcome
          try {
            requireValue(
              tool,
              'tool_disabled',
              '该工具本轮未获准使用，请勿重试；请使用允许的工具或直接回答。'
            )
            requireValue(
              this.validator.compile(tool.parametersSchema)(call.input),
              'invalid_tool_input'
            )
            outcome = await tool.execute(
              copy(call.input),
              { turnId: request.turnId, assistantMessageId: responseId, callId: call.toolCallId },
              signal
            )
            requireValue(
              tool.mode !== 'async' || ['accepted', 'failed'].includes(outcome.status),
              'invalid_tool_result'
            )
          } catch (error) {
            if (signal?.aborted) throw error
            outcome = { status: 'failed', problem: problem(error) }
          }
          await observer.onToolResult({
            id: uuid(),
            kind: 'tool-result',
            assistantMessageId: responseId,
            callId: call.toolCallId,
            origin: 'tool',
            outcome,
            extensions: {}
          })
          results.push({
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: { type: 'json', value: outcome }
          })
        }
        messages.push({ role: 'tool', content: results })
        nextPhase = 'tool-followup'
        // 工具响应中的普通说明不是最终台词 JSON；不能把它当作格式错误开启新 user 轮次。
        continue
      }
      if (lines) return { status: 'completed', usage }
      if (parsed) {
        requireValue(canRepair, 'invalid_output', '模型返回了无法解析的内容，请尝试重新生成')
        // 为什么格式错误时向当前 messages 追加提示继续循环，而不是从头重新发起整轮生成：
        // 之前的步骤中可能已经执行过具有副作用的工具调用，保留已有工具结果并仅要求模型修正 JSON 格式，可避免重复执行工具。
        repairs += 1
        nextPhase = 'format-repair'
        appendPromptAddition(correctionPrompt(parsed, request, pendingTranslation))
        continue
      }
      if (request.chatgptWebSearch && web.calls.length) {
        // 订阅端点可能先结束搜索响应，接续请求携带已完成的搜索结果。
        if (content.some((part) => part.type === 'tool-result')) continue
        const issue = web.calls.find((call) => call.outcome.status === 'failed')?.outcome.problem
        if (issue) throw failure(issue.code, issue.message, issue.retryable)
      }
      throw failure('empty_response', '模型返回空响应。')
    }
    throw failure('step_limit', '本轮工具循环达到上限。')
  }

  /**
   * 预估给定生成请求的上下文 Token 占用，并检查是否超出预算或存在附件能力不兼容问题。
   * @param {ContextInspectionRequest} request 待检查的上下文与生成配置。
   * @returns {Promise<ContextInspection>} 上下文 Token 预估结果与能力诊断信息。
   */
  async inspectContext(request, preparedMessages = null) {
    const messages = preparedMessages ?? (await this.messages(request, true))
    const material = JSON.stringify({
      system: this.system(request),
      messages,
      ...(request.deepseek?.native.length ? { nativeTools: request.deepseek.native } : {}),
      ...(request.chatgptWebSearch ? { nativeTools: ['web_search'] } : {}),
      tools: (request.toolDefinitions ?? request.tools).map((tool) => ({
        name: tool.name,
        description: tool.description,
        parametersSchema: tool.parametersSchema
      }))
    })
    const hasAttachments =
      request.scenario?.referenceFiles?.some((file) => file.mediaType?.startsWith('image/')) ||
      [...request.history.flatMap((turn) => turn.messages), request.input?.message].some(
        (message) => message?.attachments?.length
      )
    const hasOpaqueReasoning = messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) =>
          Object.values(part.providerOptions ?? {}).some(
            (options) =>
              options.signature ||
              options.redactedData ||
              options.reasoningEncryptedContent ||
              options.thoughtSignature
          )
        )
    )
    // 签名和密文的字节长度不是模型实际读取的 Token 数，不能据此误报超出预算。
    const hasMessageReasoning = messages.some(
      (message) =>
        message.providerOptions?.openaiCompatible?.reasoning_details?.length ||
        message.nativeMetadata?.server_tool_calls?.length
    )
    const estimatedInputTokens =
      hasAttachments || hasOpaqueReasoning || hasMessageReasoning
        ? null
        : Math.ceil(Buffer.byteLength(material, 'utf8') / 3)
    const modelLimit = request.connection.capabilities.contextTokens ?? null
    const { budget, reservedOutputTokens, inputBudget, thresholdTokens } = contextBudget(request)
    let fit = 'unknown'
    if (estimatedInputTokens !== null)
      fit = estimatedInputTokens <= inputBudget ? 'fits' : 'over-budget'
    if (inputBudget < 0) fit = 'over-budget'
    return {
      estimatedInputTokens,
      reservedOutputTokens,
      effectiveBudget: budget,
      thresholdTokens,
      modelLimit,
      limitSource: request.connection.capabilities.contextSource ?? null,
      fit,
      compression: {
        enabled: request.options.compression.enabled,
        abstractMessageId: null,
        retainedTurns: request.options.compression.retainedTurns
      },
      lastUsage: null,
      attachmentDecisions: await this.attachments.diagnostics(request),
      problems: []
    }
  }

  /**
   * 调用模型将指定的历史对话轮次与旧摘要压缩为一段新的累计摘要文本。
   * @param {CompressionRequest} request 待压缩的历史轮次、生成配置与模型连接。
   * @param {AbortSignal} [signal] 控制本次压缩请求的取消信号。
   * @returns {Promise<{ text: string, usage: TokenUsage | null }>} 生成的摘要文本与 Token 消耗记录。
   */
  async compress(request, signal) {
    const system = this.templates.render('summary.njk', {})
    const history = semanticHistory(request.history)
    let context = null
    let previousProfile = null
    for (const turn of history) {
      context = turn.characterContext ?? context
      if (turn.characterContext) {
        // 摘要模型看到的介绍和台词署名应与当时的普通对话一致。
        const profile = this.templates.render('character-context.njk', {
          ...context,
          replacesPrevious: false
        })
        turn.characterContext = null
        if (profile !== previousProfile) {
          turn.characterContext =
            previousProfile === null
              ? profile
              : this.templates.render('character-context.njk', {
                  ...context,
                  replacesPrevious: true
                })
        }
        previousProfile = profile
      }
      for (const message of turn.messages) {
        if (message.kind !== 'assistant') continue
        message.parts = message.parts.filter((part) => part.kind !== 'reasoning')
        for (const part of message.parts) {
          if (part.kind === 'dialogue') part.lines = dialogueProjection(part.lines, context)
        }
      }
    }
    const prompt = JSON.stringify(history)
    // 摘要请求也有自己的窗口，已知超限直接交给普通历史裁剪兜底。
    const estimate = Math.ceil(Buffer.byteLength(JSON.stringify({ system, prompt }), 'utf8') / 3)
    requireValue(
      estimate <= contextBudget(request).inputBudget,
      'context_over_budget',
      '待摘要材料超出模型输入预算。'
    )
    const normalizedConn = normalizeConnection(request.connection)
    const baseTransport = request.transport ?? this.transport ?? fetch
    const diagCollector = request.diagnostics
      ? createDiagnosticTransport(baseTransport, Boolean(request.diagnostics.captureEnabled))
      : null
    const stepTransport = diagCollector?.fetch ?? request.transport ?? undefined
    const startedAt = Date.now()
    const requestSecret =
      request.secretOverride ??
      (request.connection?.credentialScope
        ? (() => {
            try {
              return this.credential(request.connection.credentialScope)
            } catch {
              return null
            }
          })()
        : null)
    let response
    try {
      response = await this.generate(
        {
          ...this.parameters(request, signal, stepTransport),
          system,
          prompt
        },
        request.connection
      )
      if (deepSeekFiltered(normalizedConn, response)) throw deepSeekRestriction('content_filter')
    } catch (error) {
      if (request.diagnostics?.recordStep) {
        const isCancelled = Boolean(signal?.aborted) || error?.name === 'AbortError'
        const stepUsage = extractDiagnosticUsage({
          response: null,
          rawBody: diagCollector?.finish() ?? null,
          protocol: normalizedConn.protocol,
          provider: normalizedConn.provider
        })
        request.diagnostics.recordStep({
          phase: 'summary',
          safetySignal: error.safetySignal,
          httpStatus: diagCollector?.attempts.at(-1)?.status,
          status: isCancelled ? 'cancelled' : 'failed',
          attempts: diagCollector?.attempts.length ?? 1,
          durationMs: Date.now() - startedAt,
          usage: stepUsage,
          secrets: requestSecret ? [requestSecret] : [],
          snapshot: request.diagnostics.captureEnabled
            ? {
                overview: {
                  connectionName:
                    request.connection.connectionName ?? request.connection.connectionId,
                  modelId: request.connection.modelId,
                  protocol: normalizedConn.protocol,
                  usage: stepUsage,
                  error: error?.problem?.code ?? error?.name ?? 'unknown_error'
                },
                prompt: { system, prompt },
                outbound: {
                  attempts: diagCollector?.attempts ?? [],
                  responseSummary: {
                    error: error?.problem?.message ?? error?.message ?? '摘要失败'
                  }
                }
              }
            : null
        })
      }
      throw error
    }
    const stepUsage = extractDiagnosticUsage({
      response,
      rawBody: diagCollector?.finish() ?? response.response?.body ?? null,
      protocol: normalizedConn.protocol,
      provider: normalizedConn.provider
    })
    if (request.diagnostics?.recordStep) {
      request.diagnostics.recordStep({
        phase: 'summary',
        httpStatus: diagCollector?.attempts.at(-1)?.status,
        status: 'completed',
        attempts: diagCollector?.attempts.length ?? 1,
        durationMs: Date.now() - startedAt,
        usage: stepUsage,
        secrets: requestSecret ? [requestSecret] : [],
        snapshot: request.diagnostics.captureEnabled
          ? {
              overview: {
                connectionName:
                  request.connection.connectionName ?? request.connection.connectionId,
                modelId: request.connection.modelId,
                protocol: normalizedConn.protocol,
                usage: stepUsage
              },
              prompt: { system, prompt },
              outbound: {
                attempts: diagCollector?.attempts ?? [],
                responseSummary: {
                  finishReason: response.finishReason ?? null,
                  warnings: (response.warnings ?? []).slice(0, 10),
                  usage: stepUsage
                }
              }
            }
          : null
      })
    }
    requireValue(response.text?.trim(), 'empty_response')
    return {
      text: response.text.trim(),
      usage: {
        inputTokens: stepUsage.inputTokens,
        outputTokens: stepUsage.outputTokens,
        reasoningTokens: stepUsage.reasoningTokens
      }
    }
  }
}
