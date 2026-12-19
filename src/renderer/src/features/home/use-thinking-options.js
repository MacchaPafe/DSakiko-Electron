import { useEffect, useRef, useState } from 'react'
const labels = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', minimal: '最低' }
/** @param {import('./home-flow.js').HomeFlow} flow 当前对话。 @returns {object|null} 支持的强度和已确认选择。 */
export function useThinkingOptions(flow) {
  const { model, value } = flow.reasoningState()
  const caps = model?.capabilities ?? {}
  const efforts = (caps.reasoningEfforts ?? []).filter((level) => level !== 'none')
  const canDisable = Boolean(caps.reasoningToggle || caps.reasoningEfforts?.includes('none'))
  const unavailable = Boolean(
    value.enabled &&
    value.effort &&
    caps.reasoning?.status === 'supported' &&
    !efforts.includes(value.effort)
  )
  const [notice, setNotice] = useState(null)
  const identity = JSON.stringify([flow.state.target, model?.connectionId, model?.modelId])
  const repaired = useRef(null)
  useEffect(() => {
    if (!unavailable || repaired.current === identity) return
    repaired.current = identity
    void flow.setReasoning({ enabled: true, effort: null }).then((saved) => {
      if (saved) {
        repaired.current = null
        setNotice(identity)
      }
    })
  }, [unavailable, flow, identity])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(timer)
  }, [notice])
  if (!model || caps.reasoning?.status !== 'supported') return null
  const options = [
    {
      value: 'default',
      label: caps.reasoningDefault
        ? '默认（' + (labels[caps.reasoningDefault] ?? caps.reasoningDefault) + '）'
        : '默认'
    }
  ]
  if (canDisable) options.unshift({ value: 'off', label: '关闭' })
  for (const effort of efforts) options.push({ value: effort, label: labels[effort] ?? effort })
  function choose(choice) {
    let selectedEffort = choice
    if (choice === 'off') selectedEffort = value.effort
    if (choice === 'default') selectedEffort = null
    repaired.current = null
    setNotice(null)
    void flow.setReasoning({
      enabled: choice !== 'off',
      effort: selectedEffort
    })
  }
  let choice = value.effort ?? 'default'
  if (!value.enabled && options.some((o) => o.value === 'off')) choice = 'off'
  if (!options.some((o) => o.value === choice)) choice = 'default'
  const label = options.find((option) => option.value === choice).label
  return { choice, options, label, choose, notice: notice === identity }
}
