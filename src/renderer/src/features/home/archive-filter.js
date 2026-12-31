/** @param {object[]} chats 对话目录。 @param {Map<string,string>} names 角色索引。 @param {object} filter 类型、角色集合及搜索词。 @returns {Map<string,object[]>} 单人对话按角色分组，多人剧场只出现一次。 */
export function archiveGroups(chats, names, { mode, roles, query }) {
  const groups = new Map()
  const theatre = []
  for (const chat of chats) {
    const ids = chat.characterIds ?? []
    const scripted = chat.mode === 'scripted-dialogue'
    if (mode !== 'all' && (mode === 'theatre') !== scripted) continue
    if (roles.size && !ids.some((id) => roles.has(id))) continue
    const labels = ids.map((id) => names.get(id) ?? id)
    if (scripted) labels.push('小剧场')
    if (chat.participantIssue) labels.push('角色缺失')
    if (query && ![chat.title, ...labels].some((label) => label?.toLowerCase().includes(query)))
      continue
    if (scripted) theatre.push(chat)
    else {
      const id = ids[0] ?? ''
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(chat)
    }
  }
  if (theatre.length) groups.set(null, theatre)
  return groups
}
