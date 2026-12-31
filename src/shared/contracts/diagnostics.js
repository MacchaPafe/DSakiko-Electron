/**
 * 开发者诊断模块共享数据契约。
 * 本文件仅包含类型定义与纯常量，不导入 Electron、Node 或 React 运行时。
 */

export const MAX_DIAGNOSTIC_EXPORT_BYTES = 16 * 1024 * 1024

/** @typedef {'run' | 'chat'} DiagnosticExportScope */

/**
 * @typedef {object} DiagnosticExportPreview
 * @property {string} filename 建议的保存文件名。
 * @property {boolean} includeContent 是否请求包含仍可用的快照正文。
 * @property {number} runCount 导出的诊断运行数。
 * @property {string} warning 正文和脱敏范围说明。
 * @property {string} content 用于预览、复制和保存的 JSON。
 * @property {number} byteSize JSON 的 UTF-8 字节数。
 */

/** @typedef {'generation' | 'tool-followup' | 'format-repair' | 'summary'} DiagnosticStepPhase */
/** @typedef {'completed' | 'failed' | 'cancelled'} DiagnosticStepStatus */

/**
 * @typedef {object} DiagnosticStepUsage
 * @property {number} stepIndex 从 1 开始的模型调用序号。
 * @property {DiagnosticStepPhase} phase 请求阶段。
 * @property {DiagnosticStepStatus} status 该步结束状态。
 * @property {number} attempts 实际发出的模型 HTTP 请求次数。
 * @property {number} durationMs 模型调用耗时（毫秒），含重试等待。
 * @property {number | null} inputTokens 输入总 Token。
 * @property {number | null} outputTokens 输出总 Token。
 * @property {number | null} reasoningTokens 推理/思考 Token。
 * @property {'content_filter' | 'content_exists_risk' | null} safetySignal 明确的服务端限制标记，与本地是否采纳台词无关。
 * @property {number | null} httpStatus 本步最后一次 HTTP 尝试的响应状态，未收到响应时为空。
 * @property {number | null} safetyTokens 已计入输出的审核 Token，未上报时为 null。
 * @property {number | null} cacheReadTokens 命中缓存的输入 Token。
 * @property {number | null} cacheWriteTokens 新写入缓存的输入 Token。
 * @property {number | null} cacheHitRate 命中率（0–1），总输入无效或缓存读取字段未知时为 null。
 * @property {{mode: string, fields: string[], reason?: string, performanceUpdate?: string[]}} [runtimeControls] 本轮初始配置及本步追加的演出配置，不含提示词正文。
 * @property {{mode: string, result: string, fixes: object[], issues: object[]}} [dialogue] 台词校验、修复方式与结果，仅含行号和字段原因。
 * @property {boolean} cacheReported 服务端是否明确返回了有效的缓存读取 Token 数。
 * @property {boolean} hasSnapshot 该步是否仍保留在内存中的完整快照。
 */

/**
 * @typedef {object} DiagnosticRunSummary
 * @property {string} runId 诊断运行 ID。
 * @property {string} chatId 所属会话 ID。
 * @property {string | null} turnId 关联的 Turn ID；失败未建 Turn 或独立手动摘要为 null。
 * @property {'turn' | 'manual-summary'} kind 运行类型。
 * @property {string} startedAt 开始时间（ISO 字符串）。
 * @property {string | null} completedAt 结束时间（ISO 字符串）。
 * @property {'running' | 'completed' | 'failed' | 'cancelled'} status 运行状态。
 * @property {string} connectionName 连接显示名称。
 * @property {string} modelId 模型 ID。
 * @property {string} protocol 协议标识。
 * @property {string[]} events 已知影响缓存或结构的事件标记。
 * @property {DiagnosticStepUsage[]} steps 按顺序记录的各步统计。
 */

/**
 * @typedef {object} DiagnosticStepSnapshot
 * @property {string} runId 诊断运行 ID。
 * @property {number} stepIndex 从 1 开始的模型调用序号。
 * @property {object} overview 组装概览（连接、模型、协议、思考参数、工具、世界书、预算与用量）。
 * @property {object} prompt 组装后的 Prompt（System Prompt、runtime_controls 与消息块）。
 * @property {object} outbound 各次 HTTP 尝试的最终请求、实际响应和 SDK 响应摘要（已裁剪、脱敏）。
 */

/**
 * @typedef {object} FakeFaultConfig
 * @property {number} [delayMs] 延迟响应毫秒数。
 * @property {number | null} [httpStatus] 模拟返回的 HTTP 错误状态码（如 429 或 500）。
 * @property {number} [httpErrorCount] 连续返回错误响应的次数。
 * @property {boolean} [interruptStream] 在慢速 SSE 发送第一个片段后断开连接。
 * @property {number | null} [compressionThresholdTokens] Fake 运行的摘要触发阈值。
 */

/**
 * @typedef {object} FakeServerStatus
 * @property {boolean} available 当前构建是否包含 Fake 诊断服务。
 * @property {boolean} running Fake 服务是否正在运行。
 * @property {string | null} baseUrl 当前监听地址（含 /v1）。
 * @property {'chat-completions'} protocol 当前协议。
 * @property {string | null} connectionId 当前临时连接 ID。
 * @property {string | null} modelId 当前临时模型 ID。
 * @property {string | null} responsesModelId Responses 协议的临时模型 ID。
 * @property {Record<string, { scenarioId: string, fault: FakeFaultConfig | null }>} pendingScenarios 按会话记录的待执行一次性剧本。
 * @property {Record<string, { scenarioId: string, fault: FakeFaultConfig | null }>} chatScenarios 当前服务实例中持续生效的会话剧本。
 */

/**
 * @typedef {object} DiagnosticsState
 * @property {boolean} enabled 开发者模式当前是否生效（设置或环境变量）。
 * @property {boolean} envOverride 是否通过环境变量强制开启本次运行的开发者模式。
 * @property {boolean} showUsageSummary 是否在对话历史卡片显示首步缓存与 Token 摘要。
 * @property {FakeServerStatus} fakeServer Fake 诊断服务状态。
 */

/** @type {readonly { id: string, title: string, description: string }[]} Fake 剧本目录。 */
export const FAKE_DIAGNOSTIC_SCENARIOS = Object.freeze([
  {
    id: 'format_repair',
    title: '格式修复与工具幂等（首版）',
    description:
      '执行一次 export_document，随后返回破损台词触发格式修复再输出合法台词；三步分别覆盖缓存字段缺失、0% 与正命中率。'
  },
  { id: 'ask_user', title: '提问与异步回答', description: '生成选择题并接收回答或跳过结果。' },
  {
    id: 'start_lottery',
    title: '抽签与结果交付',
    description: '生成抽签卡片并通过自动轮次接收签项。'
  },
  { id: 'live2d_chain', title: 'Live2D 查询和换装', description: '用查询结果切换到现有服装。' },
  { id: 'reminder', title: '定时提醒', description: '查询时间并登记十秒后的提醒。' },
  {
    id: 'file_roundtrip',
    title: '文件读取、搜索和导出',
    description: '读取并整理已准备好的 GBK 文件。'
  },
  {
    id: 'system_info',
    title: '系统、时间和天气',
    description: '在同一步执行三个工具，天气使用固定结果。'
  },
  { id: 'web_lookup', title: '搜索并分页读网页', description: '通过固定搜索结果读取两页正文。' },
  { id: 'disabled_tool', title: '禁用工具隔离', description: '在本轮禁用导出工具并尝试调用它。' },
  { id: 'max_steps', title: '工具循环上限', description: '持续查询时间直到触发模型步骤上限。' },
  { id: 'slow_stream', title: '慢速 SSE 与停止', description: '分段返回台词，供中途停止。' },
  {
    id: 'http_error',
    title: 'HTTP 失败与重试',
    description: '默认先返回一次 500，可改为其他故障配置。'
  },
  { id: 'cache_sim', title: '缓存用量三态', description: '三步分别上报缺失、零和正数。' },
  {
    id: 'responses',
    title: 'Responses 工具回传',
    description: '查询时间并校验 Responses 函数结果回传。'
  }
])

/** 诊断运行中用于提示缓存或结构变化的已知事件代码。 */
export const DIAGNOSTIC_EVENT_LABELS = Object.freeze({
  model_changed: '模型或连接变化',
  history_edited: '历史已编辑或重生成',
  history_compressed: '触发历史摘要',
  tools_changed: '工具声明或允许名单变化',
  format_repaired: '发生格式修复'
})
