const omission = /\[(?:已裁剪|已省略|已排除|已脱敏|已隐藏|已遮盖)|\*\*\*REDACTED\*\*\*/u

function incomplete(value) {
  if (typeof value === 'string') return omission.test(value)
  if (!value || typeof value !== 'object') return false
  if (value.omittedPayload || value.truncated || value.__truncatedKeys) return true
  return Object.values(value).some(incomplete)
}

function compareBlock(section, before, after, index = null) {
  if (incomplete(before) || incomplete(after))
    return { kind: 'unavailable', section, index, reason: '该块含有裁剪、省略或脱敏数据。' }
  const left =
    typeof before === 'string' && typeof after === 'string' ? before : JSON.stringify(before)
  const right =
    typeof before === 'string' && typeof after === 'string' ? after : JSON.stringify(after)
  if (left === right) return null
  if (left === undefined || right === undefined)
    return { kind: 'changed', section, index, offset: 0 }
  let offset = 0
  while (offset < left.length && offset < right.length && left[offset] === right[offset])
    offset += 1
  return { kind: 'changed', section, index, offset }
}

/**
 * @param {object} before 上一次同类型的脱敏快照。
 * @param {object} after 本次同类型的脱敏快照。
 * @returns {object} 可见结构中最早改变的块及字符位置。
 */
export function comparePromptPrefix(before, after) {
  if (!before?.prompt?.messages || !after?.prompt?.messages) {
    return { kind: 'unavailable', reason: '请求快照未采集或已被淘汰。' }
  }
  const older = before.prompt
  const newer = after.prompt
  for (const [section, left, right] of [
    ['system', older.system, newer.system],
    ['tools', older.toolDeclarations, newer.toolDeclarations]
  ]) {
    const difference = compareBlock(section, left, right)
    if (difference) return difference
  }
  for (let index = 0; index < Math.max(older.messages.length, newer.messages.length); index += 1) {
    const difference = compareBlock('messages', older.messages[index], newer.messages[index], index)
    if (difference) return difference
  }
  return { kind: 'same' }
}
