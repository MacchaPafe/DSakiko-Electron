/** @param {string} text 输入框全文。 @returns {string|null} 单行开发者命令查询。 */
export function diagnosticCommandQuery(text) {
  if (!text.startsWith('$') || text.startsWith('$$') || /[\r\n]/u.test(text)) return null
  return text.slice(1)
}

/** @param {string} text 普通消息草稿。 @returns {string} 开发者模式下解除单行美元符号转义。 */
export function unescapeDiagnosticMessage(text) {
  return text.startsWith('$$') && !/[\r\n]/u.test(text) ? text.slice(1) : text
}
