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
  const genSteps = run.steps.filter((step) => step.phase !== 'summary').length
  return `首步缓存 ${cacheText} · 首步输出 ${outputText} · ${genSteps} 步`
}
