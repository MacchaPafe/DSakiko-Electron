/**
 * 开发者诊断内存存储与生命周期管理。
 * 所有统计与快照均仅保存在后端内存，不落盘、不进入聊天存档或常规日志。
 */

import { failure, uuid } from '../core/support.js'
import { MAX_DIAGNOSTIC_EXPORT_BYTES } from '../../shared/contracts/diagnostics.js'
import { fitStepSnapshot, MAX_STEP_SNAPSHOT_BYTES } from './sanitize.js'
import { compareOutboundBodies } from './outbound-comparison.js'
import { comparePromptPrefix } from './prefix.js'

const MAX_RUNS_PER_CHAT = 20
const MAX_STEPS_PER_CHAT = 40
const MAX_GLOBAL_STEPS = 512
const MAX_GLOBAL_SNAPSHOT_BYTES = 16 * 1024 * 1024

/**
 * 开发者诊断运行时状态管理器。
 */
export class DiagnosticsStore {
  /**
   * @param {object} options 配置项。
   * @param {() => Promise<boolean>} options.readEnabled 读取设置中的开发者模式持久化开关。
   * @param {() => Promise<boolean>} options.readShowUsage 读取设置中的摘要显示开关。
   * @param {boolean} [options.envOverride] 是否通过环境变量强制开启本次运行的开发者模式。
   * @param {object | null} [options.fakeServer] 测试构建注入的 FakeProtocolServer 实例；公开发行包为 null。
   */
  constructor({ readEnabled, readShowUsage, envOverride = false, fakeServer = null }) {
    this.readEnabled = readEnabled
    this.readShowUsage = readShowUsage
    this.envOverride = Boolean(envOverride)
    this.fakeServer = fakeServer
    /** @type {boolean} */
    this.enabledCache = Boolean(envOverride)
    /** @type {Map<string, { captureEnabled: boolean, generation: number, runs: object[], lastSignature: object | null, previousRequest: object | null }>} */
    this.chats = new Map()
    /** @type {Map<string, { chatId: string, runId: string, stepIndex: number, data: object, byteSize: number, truncated: boolean }>} */
    this.snapshots = new Map()
    /** @type {Array<{ chatId: string, runId: string, stepIndex: number }>} */
    this.globalStepOrder = []
    this.totalSnapshotBytes = 0
  }

  /**
   * 同步开发者模式生效状态；当模式从开启变为关闭时立即清空全部缓冲并停服。
   * @returns {Promise<boolean>} 当前开发者模式是否生效。
   */
  async syncEnabled() {
    const persisted = await this.readEnabled()
    const next = Boolean(persisted || this.envOverride)
    if (this.enabledCache && !next) {
      await this.clearAll()
    }
    this.enabledCache = next
    return next
  }

  /**
   * 获取开发者模式整体公开状态。
   * @returns {Promise<import('../../shared/contracts/diagnostics.js').DiagnosticsState>} 诊断状态。
   */
  async getState() {
    const enabled = await this.syncEnabled()
    const showUsageSummary = await this.readShowUsage()
    const fakeServer = this.fakeServer
      ? this.fakeServer.getStatus()
      : {
          available: false,
          running: false,
          baseUrl: null,
          protocol: 'chat-completions',
          connectionId: null,
          modelId: null,
          responsesModelId: null,
          pendingScenarios: {},
          chatScenarios: {}
        }
    return {
      enabled,
      envOverride: this.envOverride,
      showUsageSummary,
      fakeServer
    }
  }

  /**
   * 校验开发者模式已开启，否则拒绝诊断接口调用。
   */
  async requireEnabled() {
    const enabled = await this.syncEnabled()
    if (!enabled) throw failure('diagnostics_disabled', '开发者模式未开启。')
  }

  ensureChat(chatId) {
    let entry = this.chats.get(chatId)
    if (!entry) {
      entry = {
        captureEnabled: false,
        generation: 1,
        runs: [],
        lastSignature: null,
        previousRequest: null
      }
      this.chats.set(chatId, entry)
    }
    return entry
  }

  snapshotKey(chatId, runId, stepIndex) {
    return `${chatId}:${runId}:${stepIndex}`
  }

  /**
   * 设置某个会话是否采集完整请求快照；关闭时立即清空该会话快照并递增采集代次。
   * @param {string} chatId 会话 ID。
   * @param {boolean} enabled 是否开启采集。
   * @returns {Promise<{ chatId: string, captureEnabled: boolean }>} 更新后的会话采集状态。
   */
  async setChatCapture(chatId, enabled) {
    await this.requireEnabled()
    const entry = this.ensureChat(chatId)
    const next = Boolean(enabled)
    if (entry.captureEnabled && !next) {
      entry.generation += 1
      this.evictChatSnapshots(chatId)
    } else if (!entry.captureEnabled && next) {
      entry.generation += 1
    }
    entry.captureEnabled = next
    return { chatId, captureEnabled: next }
  }

  /**
   * 读取某会话的轻量诊断运行列表与采集开关状态。
   * @param {string} chatId 会话 ID。
   * @returns {Promise<{ chatId: string, captureEnabled: boolean, runs: import('../../shared/contracts/diagnostics.js').DiagnosticRunSummary[] }>} 会话诊断数据。
   */
  async listChatRuns(chatId) {
    await this.requireEnabled()
    const entry = this.chats.get(chatId)
    if (!entry) return { chatId, captureEnabled: false, runs: [] }
    return {
      chatId,
      captureEnabled: entry.captureEnabled,
      runs: entry.runs.map((run) => ({
        ...run,
        events: [...run.events],
        steps: run.steps.map((step) => ({
          ...step,
          hasSnapshot: this.snapshots.has(this.snapshotKey(chatId, run.runId, step.stepIndex))
        }))
      }))
    }
  }

  /**
   * 按需读取指定 Step 的完整脱敏快照正文。
   * @param {string} chatId 会话 ID。
   * @param {string} runId 诊断运行 ID。
   * @param {number} stepIndex Step 序号。
   * @returns {Promise<import('../../shared/contracts/diagnostics.js').DiagnosticStepSnapshot | null>} 快照对象或 null。
   */
  async getStepSnapshot(chatId, runId, stepIndex) {
    await this.requireEnabled()
    const item = this.snapshots.get(this.snapshotKey(chatId, runId, stepIndex))
    if (!item) return null
    return {
      runId,
      stepIndex,
      overview: item.data.overview,
      prompt: item.data.prompt,
      outbound: item.data.outbound,
      truncated: item.truncated,
      byteSize: item.byteSize
    }
  }

  /** @param {string} chatId 对话 ID。 @returns {Promise<object>} 最近两次匹配的首步快照及可见前缀比较结果。 */
  async comparePromptPrefix(chatId) {
    const { runs } = await this.listChatRuns(chatId)
    const latest = runs.findLast((run) => run.steps.some((step) => step.phase === 'generation'))
    if (!latest) return { kind: 'unavailable', reason: '尚无首个生成步骤。' }
    const previous = runs
      .slice(0, runs.indexOf(latest))
      .findLast(
        (run) =>
          run.connectionId === latest.connectionId &&
          run.connectionName === latest.connectionName &&
          run.modelId === latest.modelId &&
          run.protocol === latest.protocol &&
          run.steps.some((step) => step.phase === 'generation')
      )
    if (!previous)
      return { kind: 'unavailable', reason: '同一连接、模型和协议下还没有两次可比的生成。' }
    const pairs = [previous, latest].map((run) => {
      const step = run.steps.find((item) => item.phase === 'generation')
      const snapshot = this.snapshots.get(this.snapshotKey(chatId, run.runId, step.stepIndex))
      return { snapshot, runId: run.runId, usage: step }
    })
    return {
      ...comparePromptPrefix(pairs[0].snapshot?.data, pairs[1].snapshot?.data),
      runs: pairs.map(({ runId, usage }) => ({ runId, usage }))
    }
  }

  /**
   * 开始一次新的诊断运行，返回采集令牌（含会话采集代次，用于校验在途回调）。
   * @param {object} params 运行元信息。
   * @param {string} params.chatId 会话 ID。
   * @param {'turn' | 'manual-summary'} params.kind 运行类型。
   * @param {string} params.connectionName 连接名。
   * @param {string} [params.connectionId] 运行中的连接标识，用于匹配名前缀相同的连接。
   * @param {string} params.modelId 模型 ID。
   * @param {string} params.protocol 协议。
   * @param {string[]} [params.declaredTools] 声明的工具列表。
   * @param {string[]} [params.allowedTools] 允许的工具列表。
   * @param {string[]} [params.initialEvents] 初始事件标记。
   * @returns {Promise<{ runId: string, chatId: string, captureEnabled: boolean, generation: number } | null>} 采集句柄；开发者模式关闭时返回 null。
   */
  async beginRun({
    chatId,
    kind = 'turn',
    connectionName = '',
    connectionId = '',
    modelId = '',
    protocol = '',
    declaredTools = [],
    allowedTools = [],
    initialEvents = []
  }) {
    if (!(await this.syncEnabled())) return null
    const entry = this.ensureChat(chatId)
    const events = new Set(initialEvents)
    const signature = {
      connectionName,
      connectionId,
      modelId,
      protocol,
      declaredTools: [...declaredTools].sort().join(','),
      allowedTools: [...allowedTools].sort().join(',')
    }
    if (entry.lastSignature) {
      if (
        entry.lastSignature.connectionName !== signature.connectionName ||
        entry.lastSignature.connectionId !== signature.connectionId ||
        entry.lastSignature.modelId !== signature.modelId ||
        entry.lastSignature.protocol !== signature.protocol
      ) {
        events.add('model_changed')
      }
      if (
        entry.lastSignature.declaredTools !== signature.declaredTools ||
        entry.lastSignature.allowedTools !== signature.allowedTools
      ) {
        events.add('tools_changed')
      }
    }
    entry.lastSignature = signature

    const runId = uuid()
    const run = {
      runId,
      chatId,
      turnId: null,
      kind,
      startedAt: new Date().toISOString(),
      completedAt: null,
      status: 'running',
      connectionName,
      connectionId,
      modelId,
      protocol,
      events: Array.from(events),
      steps: []
    }
    entry.runs.push(run)
    this.enforceChatRunLimits(chatId)
    return {
      runId,
      chatId,
      captureEnabled: entry.captureEnabled,
      generation: entry.generation
    }
  }

  /** 在裁剪前逐次与紧邻的 HTTP 请求比较，比较结果随当前快照一起淘汰。 */
  withRequestComparisons(run, stepIndex, step, previous) {
    const outbound = step.snapshot.outbound
    const attempts = outbound?.attempts
    if (!Array.isArray(attempts) || !attempts.length) return step.snapshot
    const priorRun = previous && this.findRun(run.chatId, previous.runId)
    const priorStep = priorRun?.steps.find((item) => item.stepIndex === previous.stepIndex)
    const priorData =
      previous &&
      this.snapshots.get(this.snapshotKey(run.chatId, previous.runId, previous.stepIndex))?.data
    let ref = previous
    let prior = priorData?.outbound?.attempts?.find(
      (item) => item.attemptIndex === previous.attemptIndex
    )
    let priorHits = priorStep?.cacheReadTokens ?? null
    const comparable =
      priorRun &&
      priorRun.protocol === run.protocol &&
      priorRun.modelId === run.modelId &&
      (priorRun.connectionId || priorRun.connectionName) ===
        (run.connectionId || run.connectionName)
    const compared = attempts.map((attempt, index) => {
      // SDK 用量归属于完成本 Step 的最后一次尝试，重试前的失败请求没有该用量。
      const hits = index === attempts.length - 1 ? (step.usage?.cacheReadTokens ?? null) : null
      let comparison
      if (!ref) comparison = { reason: '这是本会话记录的首个出站请求。' }
      else if (
        !prior ||
        (!index && !comparable) ||
        prior.url !== attempt.url ||
        prior.method !== attempt.method
      ) {
        comparison = {
          previous: ref,
          reason: prior ? '连接、模型、协议或请求端点已变化。' : '上一请求的快照未采集或已淘汰。'
        }
      } else {
        comparison = {
          previous: ref,
          ...compareOutboundBodies(prior, attempt),
          previousCacheReadTokens: priorHits,
          currentCacheReadTokens: hits,
          cacheReadDelta: hits !== null && priorHits !== null ? hits - priorHits : null
        }
      }
      ref = { runId: run.runId, stepIndex, attemptIndex: attempt.attemptIndex }
      prior = attempt
      priorHits = hits
      return { ...attempt, comparison }
    })

    return { ...step.snapshot, outbound: { ...outbound, attempts: compared } }
  }

  /**
   * 为已有诊断运行关联 Turn ID。
   */
  attachTurn(handle, turnId) {
    if (!handle) return
    const run = this.findRun(handle.chatId, handle.runId)
    if (run) run.turnId = turnId
  }

  /**
   * 为诊断运行追加事件标记（如 history_compressed、format_repaired）。
   */
  addEvent(handle, eventCode) {
    if (!handle) return
    const run = this.findRun(handle.chatId, handle.runId)
    if (run && !run.events.includes(eventCode)) run.events.push(eventCode)
  }

  /**
   * 记录单次应用层模型调用的统计与可选快照；写入前严格核对开发者模式与采集代次。
   * @param {{ runId: string, chatId: string, captureEnabled: boolean, generation: number } | null} handle 运行句柄。
   * @param {object} step 统计与快照载荷。
   */
  recordStep(handle, step) {
    if (!handle || !this.enabledCache) return
    const entry = this.chats.get(handle.chatId)
    if (!entry) return
    const run = entry.runs.find((item) => item.runId === handle.runId)
    if (!run) return

    const stepIndex = (run.steps.at(-1)?.stepIndex ?? 0) + 1
    if (step.phase === 'format-repair' && !run.events.includes('format_repaired')) {
      run.events.push('format_repaired')
    }
    if (step.phase === 'summary' && !run.events.includes('history_compressed')) {
      run.events.push('history_compressed')
    }

    const canWriteSnapshot =
      handle.captureEnabled &&
      entry.captureEnabled &&
      entry.generation === handle.generation &&
      step.snapshot != null

    const attemptCount = step.attempts ?? 1
    const previous = entry.previousRequest
    if (attemptCount > 0) {
      entry.previousRequest = { runId: run.runId, stepIndex, attemptIndex: attemptCount }
    }

    let hasSnapshot = false
    if (canWriteSnapshot) {
      const snapshot = this.withRequestComparisons(run, stepIndex, step, previous)
      const fitted = fitStepSnapshot(snapshot, step.secrets ?? [])
      if (fitted.byteSize <= MAX_STEP_SNAPSHOT_BYTES) {
        const key = this.snapshotKey(handle.chatId, handle.runId, stepIndex)
        this.snapshots.set(key, {
          chatId: handle.chatId,
          runId: handle.runId,
          stepIndex,
          data: fitted.snapshot,
          byteSize: fitted.byteSize,
          truncated: fitted.truncated
        })
        this.totalSnapshotBytes += fitted.byteSize
        this.enforceGlobalSnapshotLimit()
        hasSnapshot = this.snapshots.has(key)
      }
    }

    run.steps.push({
      stepIndex,
      phase: step.phase,
      status: step.status,
      attempts: attemptCount,
      durationMs: Math.max(0, Math.round(step.durationMs ?? 0)),
      inputTokens: step.usage?.inputTokens ?? null,
      outputTokens: step.usage?.outputTokens ?? null,
      reasoningTokens: step.usage?.reasoningTokens ?? null,
      safetyTokens: step.usage?.safetyTokens ?? null,
      safetySignal: step.safetySignal ?? null,
      httpStatus: step.httpStatus ?? null,
      cacheReadTokens: step.usage?.cacheReadTokens ?? null,
      cacheWriteTokens: step.usage?.cacheWriteTokens ?? null,
      cacheHitRate: step.usage?.cacheHitRate ?? null,
      cacheReported: Boolean(step.usage?.cacheReported),
      ...(step.dialogue && { dialogue: step.dialogue }),
      ...(step.runtimeControls && { runtimeControls: step.runtimeControls }),
      hasSnapshot
    })

    this.globalStepOrder.push({ chatId: handle.chatId, runId: handle.runId, stepIndex })
    this.enforceChatStepLimits(handle.chatId)
    this.enforceGlobalStepLimit()
  }

  /**
   * 标记诊断运行结束状态。
   */
  finishRun(handle, status) {
    if (!handle) return
    const run = this.findRun(handle.chatId, handle.runId)
    if (!run) return
    run.status = status
    run.completedAt = new Date().toISOString()
  }

  /**
   * 生成单次运行或整个会话的诊断导出 JSON 预览。
   * 默认仅含结构、统计和允许的安全元数据；显式勾选 includeContent 时才包含裁剪脱敏后的正文。
   * @param {string} chatId 会话 ID。
   * @param {string | null} runId 单次运行的 ID；整个会话导出时忽略。
   * @param {{ includeContent?: boolean, scope?: import('../../shared/contracts/diagnostics.js').DiagnosticExportScope }} [options] 导出选项。
   * @returns {Promise<import('../../shared/contracts/diagnostics.js').DiagnosticExportPreview>} 预览数据。
   */
  async buildExportPreview(chatId, runId, { includeContent = false, scope = 'run' } = {}) {
    await this.requireEnabled()
    const wholeChat = scope === 'chat'
    let runs
    if (wholeChat) {
      runs = this.chats.get(chatId)?.runs ?? []
      if (!runs.length) throw failure('diagnostic_run_not_found', '本会话没有可导出的诊断记录。')
    } else {
      const run = this.findRun(chatId, runId)
      if (!run) throw failure('diagnostic_run_not_found', '找不到对应的诊断记录，可能已被清理。')
      runs = [run]
    }

    const withContent = includeContent === true
    const exportedRuns = runs.map((run) => this.exportRun(run, withContent))
    const payload = {
      schemaVersion: wholeChat ? 2 : 1,
      exportedAt: new Date().toISOString(),
      includeContent: withContent,
      ...(wholeChat ? { chatId, runs: exportedRuns } : { run: exportedRuns[0] })
    }
    let content = JSON.stringify(payload, null, 2)
    let byteSize = Buffer.byteLength(content, 'utf8')
    // 单步预算按紧凑 JSON 计量，缩进可能使整个会话超过宿主保存上限。
    if (byteSize > MAX_DIAGNOSTIC_EXPORT_BYTES) {
      content = JSON.stringify(payload)
      byteSize = Buffer.byteLength(content, 'utf8')
    }
    const shortId = wholeChat ? `chat-${chatId.slice(0, 8)}` : exportedRuns[0].runId.slice(0, 8)
    const suffix = payload.includeContent ? 'full' : 'summary'
    return {
      filename: `diagnostic-${shortId}-${suffix}.json`,
      includeContent: payload.includeContent,
      runCount: exportedRuns.length,
      warning: payload.includeContent
        ? '已包含裁剪、脱敏后的 Prompt、消息及工具输出正文。聊天与工具自由文本仍可能包含私人信息，请确认预览后再分享或保存。'
        : '默认仅包含结构、统计与允许的元数据，不含聊天、Prompt 和工具正文。',
      content,
      byteSize
    }
  }

  /**
   * @param {import('../../shared/contracts/diagnostics.js').DiagnosticRunSummary} run 仍在缓冲中的运行。
   * @param {boolean} includeContent 是否包含仍可用的快照正文。
   * @returns {object} 单次运行在两种导出范围中共用的记录。
   */
  exportRun(run, includeContent) {
    return {
      runId: run.runId,
      chatId: run.chatId,
      turnId: run.turnId,
      kind: run.kind,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      status: run.status,
      connectionName: run.connectionName,
      modelId: run.modelId,
      protocol: run.protocol,
      events: [...run.events],
      steps: run.steps.map((step) => {
        const snapshotItem = this.snapshots.get(
          this.snapshotKey(run.chatId, run.runId, step.stepIndex)
        )
        const base = {
          stepIndex: step.stepIndex,
          phase: step.phase,
          status: step.status,
          attempts: step.attempts,
          durationMs: step.durationMs,
          inputTokens: step.inputTokens,
          outputTokens: step.outputTokens,
          reasoningTokens: step.reasoningTokens,
          safetyTokens: step.safetyTokens,
          safetySignal: step.safetySignal,
          httpStatus: step.httpStatus,
          cacheReadTokens: step.cacheReadTokens,
          cacheWriteTokens: step.cacheWriteTokens,
          cacheHitRate: step.cacheHitRate,
          cacheReported: step.cacheReported,
          ...(step.dialogue && { dialogue: step.dialogue }),
          ...(step.runtimeControls && { runtimeControls: step.runtimeControls })
        }
        if (!snapshotItem) return base
        if (!includeContent) {
          const {
            connectionName,
            modelId,
            protocol,
            reasoning,
            declaredTools,
            allowedTools,
            contextInspection,
            worldbookHits
          } = snapshotItem.data.overview
          return {
            ...base,
            overview: {
              connectionName,
              modelId,
              protocol,
              reasoning,
              declaredTools,
              allowedTools,
              contextInspection,
              worldbookHitCount: Array.isArray(worldbookHits) ? worldbookHits.length : undefined
            },
            contentIncluded: false
          }
        }
        return {
          ...base,
          contentIncluded: true,
          truncated: snapshotItem.truncated,
          overview: snapshotItem.data.overview,
          prompt: snapshotItem.data.prompt,
          outbound: snapshotItem.data.outbound
        }
      })
    }
  }

  /**
   * 清除单个会话的全部诊断统计和快照，并递增代次阻止在途回调写回。
   * @param {string} chatId 会话 ID。
   */
  clearChat(chatId) {
    const entry = this.chats.get(chatId)
    if (entry) {
      entry.generation += 1
      entry.captureEnabled = false
      entry.runs = []
      entry.lastSignature = null
    }
    this.evictChatSnapshots(chatId)
    this.globalStepOrder = this.globalStepOrder.filter((item) => item.chatId !== chatId)
    this.chats.delete(chatId)
    this.fakeServer?.clearPendingForChat?.(chatId)
  }

  /**
   * 清空全应用诊断缓冲并停止 Fake 服务（关闭开发者模式或退出应用时调用）。
   */
  async clearAll() {
    for (const entry of this.chats.values()) {
      entry.generation += 1
      entry.captureEnabled = false
    }
    this.chats.clear()
    this.snapshots.clear()
    this.globalStepOrder = []
    this.totalSnapshotBytes = 0
    if (this.fakeServer) {
      await this.fakeServer.stop()
    }
  }

  findRun(chatId, runId) {
    return this.chats.get(chatId)?.runs.find((item) => item.runId === runId) ?? null
  }

  evictChatSnapshots(chatId) {
    for (const [key, item] of this.snapshots.entries()) {
      if (item.chatId !== chatId) continue
      this.totalSnapshotBytes = Math.max(0, this.totalSnapshotBytes - item.byteSize)
      this.snapshots.delete(key)
    }
  }

  evictRunSnapshots(chatId, runId) {
    for (const [key, item] of this.snapshots.entries()) {
      if (item.chatId !== chatId || item.runId !== runId) continue
      this.totalSnapshotBytes = Math.max(0, this.totalSnapshotBytes - item.byteSize)
      this.snapshots.delete(key)
    }
  }

  enforceChatRunLimits(chatId) {
    const entry = this.chats.get(chatId)
    if (!entry) return
    while (entry.runs.length > MAX_RUNS_PER_CHAT) {
      const removed = entry.runs.shift()
      this.evictRunSnapshots(chatId, removed.runId)
      this.globalStepOrder = this.globalStepOrder.filter(
        (item) => !(item.chatId === chatId && item.runId === removed.runId)
      )
    }
  }

  enforceChatStepLimits(chatId) {
    const entry = this.chats.get(chatId)
    if (!entry) return
    const countSteps = () => entry.runs.reduce((sum, run) => sum + run.steps.length, 0)
    while (countSteps() > MAX_STEPS_PER_CHAT && entry.runs.length > 0) {
      const oldest = entry.runs[0]
      if (oldest.steps.length <= 1) {
        entry.runs.shift()
        this.evictRunSnapshots(chatId, oldest.runId)
        this.globalStepOrder = this.globalStepOrder.filter(
          (item) => !(item.chatId === chatId && item.runId === oldest.runId)
        )
      } else {
        const removedStep = oldest.steps.shift()
        const key = this.snapshotKey(chatId, oldest.runId, removedStep.stepIndex)
        const snap = this.snapshots.get(key)
        if (snap) {
          this.totalSnapshotBytes = Math.max(0, this.totalSnapshotBytes - snap.byteSize)
          this.snapshots.delete(key)
        }
        this.globalStepOrder = this.globalStepOrder.filter(
          (item) =>
            !(
              item.chatId === chatId &&
              item.runId === oldest.runId &&
              item.stepIndex === removedStep.stepIndex
            )
        )
      }
    }
  }

  enforceGlobalStepLimit() {
    while (this.globalStepOrder.length > MAX_GLOBAL_STEPS) {
      const oldest = this.globalStepOrder.shift()
      const entry = this.chats.get(oldest.chatId)
      if (!entry) continue
      const run = entry.runs.find((item) => item.runId === oldest.runId)
      if (!run) continue
      run.steps = run.steps.filter((step) => step.stepIndex !== oldest.stepIndex)
      const key = this.snapshotKey(oldest.chatId, oldest.runId, oldest.stepIndex)
      const snap = this.snapshots.get(key)
      if (snap) {
        this.totalSnapshotBytes = Math.max(0, this.totalSnapshotBytes - snap.byteSize)
        this.snapshots.delete(key)
      }
      if (!run.steps.length && run.status !== 'running') {
        entry.runs = entry.runs.filter((item) => item.runId !== oldest.runId)
      }
    }
  }

  enforceGlobalSnapshotLimit() {
    for (const [key, item] of this.snapshots.entries()) {
      if (this.totalSnapshotBytes <= MAX_GLOBAL_SNAPSHOT_BYTES) break
      this.totalSnapshotBytes = Math.max(0, this.totalSnapshotBytes - item.byteSize)
      this.snapshots.delete(key)
    }
  }
}
