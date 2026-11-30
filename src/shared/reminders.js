/** @param {import('./contracts/conversation.js').Reminder[]} reminders 对话中保存的提醒。
 * @returns {import('./contracts/conversation.js').Reminder[]} 按时间排列的待提醒，包含到期后等待对话空闲的事项。 */
export function pendingReminders(reminders = []) {
  return reminders
    .filter((item) => item.state === 'enabled')
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
}
