/**
 * 将单步缓存统计格式化为可读的缓存命中率文案。
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticStepUsage} step 单步统计。
 * @returns {string} 格式化后的缓存状态文案。
 */
export function formatCacheRate(step) {
  if (!step) return '未采集'
  if (!step.cacheReported) return '服务端未提供'
  if (step.cacheHitRate === null) return '命中率不可计算'
  const percent = Math.round(step.cacheHitRate * 100)
  return `${percent}% (${step.cacheReadTokens.toLocaleString()} / ${step.inputTokens.toLocaleString()})`
}

/**
 * 格式化历史记录卡片底部的首步摘要文案。
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticRunSummary | null} run 关联的诊断运行。
 * @returns {string} 摘要文本。
 */
export function formatFirstStepSummary(run) {
  if (!run || !run.steps?.length) return '未采集'
  const firstGen = run.steps.find((step) => step.phase === 'generation') ?? run.steps[0]
  const cacheText = formatCacheRate(firstGen)
  const outputText =
    firstGen.outputTokens !== null ? firstGen.outputTokens.toLocaleString() : '未知'
  const safetyText =
    firstGen.safetyTokens == null ? '' : '（含审核 ' + firstGen.safetyTokens.toLocaleString() + '）'
  const genSteps = run.steps.filter((step) => step.phase !== 'summary').length
  return `首步缓存 ${cacheText} · 首步输出 ${outputText}${safetyText} · ${genSteps} 步`
}

/**
 * 按本会话仍保留的模型调用统计，工具续答和纠正分别计数。缺失值不进入比例分母。
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticRunSummary[]} runs 会话诊断记录。
 * @returns {{reported: number, positive: number, missing: number, tokens: number, percent: number} | null} 无上报记录时不展示统计。
 */
export function summarizeSafetyUsage(runs) {
  let reported = 0
  let positive = 0
  let missing = 0
  let tokens = 0
  for (const run of runs) {
    for (const step of run.steps) {
      if (step.phase === 'summary') continue
      if (step.safetyTokens == null) {
        missing++
        continue
      }
      reported++
      tokens += step.safetyTokens
      if (step.safetyTokens > 0) positive++
    }
  }
  if (!reported) return null
  const percent = Math.round((positive / reported) * 1000) / 10
  return { reported, positive, missing, tokens, percent }
}

/**
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticStepUsage} step 单次调用。
 * @returns {string} 仅依据服务端标记和实际处理结果显示，审核用量和台词内容不参与判断。
 */
export function formatStepIssue(step) {
  if (step.safetySignal === 'content_exists_risk') return '400 Content Exists Risk'
  if (step.safetySignal === 'content_filter')
    return step.status === 'completed' ? 'content_filter · 已采纳' : 'content_filter · 未采纳'
  if (step.status !== 'failed') return ''
  return step.httpStatus >= 400 ? 'HTTP ' + step.httpStatus : '请求失败'
}

/**
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticRunSummary | null} run 关联运行。
 * @returns {string} 标明原始步骤号，避免缓冲淘汰早期步骤后编号错位。
 */
export function formatRunIssues(run) {
  const issues = []
  for (const step of run?.steps ?? []) {
    const issue = formatStepIssue(step)
    if (!issue) continue
    const phase = step.phase === 'summary' ? '摘要' : ''
    const attempt = step.attempts > 1 ? ' 第' + step.attempts + '次尝试' : ''
    issues.push(phase + '步骤 #' + step.stepIndex + attempt + ' · ' + issue)
  }
  return issues.join('；')
}

/**
 * @param {import('../../../../shared/contracts/diagnostics.js').DiagnosticRunSummary} run 诊断运行。
 * @returns {object | undefined} 首选明确标记的请求，再定位其他失败，最后回退至首步。
 */
export function preferredDiagnosticStep(run) {
  return (
    run.steps.find((step) => step.safetySignal) ??
    run.steps.find((step) => step.status === 'failed') ??
    run.steps[0]
  )
}
