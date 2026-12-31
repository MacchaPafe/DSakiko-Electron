import { expect, test } from 'vitest'
import { archiveGroups } from '../../src/renderer/src/features/home/archive-filter.js'
const names = new Map([
  ['a', '爱音'],
  ['s', '祥子']
])
const chats = [
  { title: '甲', characterIds: ['s'] },
  { title: '剧目', characterIds: ['s', 'a'], mode: 'scripted-dialogue' },
  { title: '乙', characterIds: ['a'] },
  { title: '丙', characterIds: ['s'] },
  { title: '缺失', participantIssue: true }
]
function groups(roles = [], mode = 'all', query = '') {
  return archiveGroups(chats, names, { mode, roles: new Set(roles), query })
}
test('按角色分组且保留组内顺序，剧场独立列在末尾', () => {
  expect([...groups().keys()]).toEqual(['s', 'a', '', null])
  expect(groups().get('s')).toEqual([chats[0], chats[3]])
  expect(groups([], 'chat', '角色缺失').get('')).toEqual([chats[4]])
})
test('角色选中其一即可匹配多人剧场，叠加类型与搜索且不重复', () => {
  expect([...groups(['a']).keys()]).toEqual(['a', null])
  expect(groups(['s', 'a'], 'theatre', '爱音').get(null)).toEqual([chats[1]])
  expect(groups(['a'], 'chat', '祥子').size).toBe(0)
})
