import { createHash } from 'node:crypto'

const digestPattern = /^[0-9a-f]{64}$/

function completeFields(fields) {
  return (
    fields &&
    typeof fields === 'object' &&
    !Array.isArray(fields) &&
    Object.values(fields).every((value) => typeof value === 'string' && digestPattern.test(value))
  )
}

function changedKeys(left, right) {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(
    (key) => left[key] !== right[key]
  )
}

// 旧快照可能已经脱敏、裁剪。只有正文仍与发送时的摘要一致，才能用它定位字段。
function originalMessage(attempt, key, index) {
  const value = attempt.requestBody?.[key]?.[index]
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex')
  return hash === attempt.requestMessageDigests[index] ? value : null
}

/**
 * 比较两次 fetch 收到的 JSON 消息序列和其余顶层字段。
 * @param {object} before 前一 HTTP 尝试，可能来自有界快照。
 * @param {object} after 当前 HTTP 尝试。
 * @returns {object} 连续相同的完整消息数、差异位置及其余请求体字段的变化。
 */
export function compareOutboundBodies(before, after) {
  const left = before?.requestMessageDigests
  const right = after?.requestMessageDigests
  const key = after?.requestSequenceField ?? 'messages'
  const result = {}
  if ((before?.requestSequenceField ?? 'messages') !== key)
    return { reason: '两次请求使用不同的消息结构。' }
  if (completeFields(before?.requestFieldDigests) && completeFields(after?.requestFieldDigests)) {
    result.changedFields = changedKeys(before.requestFieldDigests, after.requestFieldDigests)
  }
  if (
    ![left, right].every(
      (list) =>
        Array.isArray(list) &&
        list.every((value) => typeof value === 'string' && digestPattern.test(value))
    )
  ) {
    return { ...result, reason: '缺少完整的出站消息摘要，无法确定相同前缀。' }
  }
  let common = 0
  while (common < left.length && common < right.length && left[common] === right[common]) common++
  Object.assign(result, {
    sequenceField: key,
    common,
    previousCount: left.length,
    currentCount: right.length
  })
  if (common < Math.min(left.length, right.length)) {
    const previous = originalMessage(before, key, common)
    const current = originalMessage(after, key, common)
    if (previous && current) {
      result.changedMessageFields = [
        ...new Set([...Object.keys(previous), ...Object.keys(current)])
      ].filter((field) => JSON.stringify(previous[field]) !== JSON.stringify(current[field]))
    }
  }
  return result
}
