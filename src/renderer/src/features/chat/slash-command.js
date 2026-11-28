/**
 * @param {string} text 输入框全文。
 * @returns {string|null} 单行斜杠查询，空查询仍处于命令模式。
 */
export function slashCommandQuery(text) {
  if (!text.startsWith('/') || text.startsWith('//') || /[\r\n]/u.test(text)) return null
  return text.slice(1)
}

/**
 * @param {string} draft 普通消息草稿。
 * @returns {string} 单行消息可以用额外的斜杠转义，保留多行文本原样。
 */
export function unescapeSlashMessage(draft) {
  if (draft.startsWith('//') && !/[\r\n]/u.test(draft)) return draft.slice(1)
  return draft
}
