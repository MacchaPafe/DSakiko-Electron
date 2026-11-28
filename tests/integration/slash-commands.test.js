import { expect, test, vi } from 'vitest'
import { HomeFlow } from '../../src/renderer/src/features/home/home-flow.js'

function fixture() {
  const client = {
    characters: { list: async () => [{ id: 'sakiko' }], listPersonas: async () => [] },
    conversations: {
      listChats: async () => [],
      observe: () => () => {},
      createChatWithTurn: vi.fn(),
      createTurn: vi.fn()
    },
    settings: { get: async () => ({}), listConnections: async () => [] }
  }
  const flow = new HomeFlow(client, { storage: null })
  flow.newChat('sakiko')
  return { flow, client }
}

test('斜杠查询不提交，转义消息重试后按原草稿清理，多行文本原样发送', async () => {
  const { flow, client } = fixture()
  flow.setDraft('/unknown')
  await flow.send()
  expect(client.conversations.createChatWithTurn).not.toHaveBeenCalled()
  expect(flow.state.draft).toBe('/unknown')

  flow.setDraft('//some/path')
  client.conversations.createChatWithTurn
    .mockRejectedValueOnce(new Error('连接中断'))
    .mockResolvedValue({ chatId: 'chat' })
  await flow.send()
  expect(flow.state.draft).toBe('//some/path')
  await flow.send()
  const [first, retry] = client.conversations.createChatWithTurn.mock.calls
  expect(first[1].text).toBe('/some/path')
  expect(first).toEqual(retry)
  expect(flow.state.draft).toBe('')

  flow.setDraft('//server/path\n下一行')
  await flow.send()
  expect(client.conversations.createTurn.mock.calls[0][1].text).toBe('//server/path\n下一行')
})

test('命令只消费原对话中未修改的查询，保留附件和新对话的输入', () => {
  const { flow } = fixture()
  flow.setDraft('/s')
  const session = flow.input()
  const attachment = { name: '笔记.txt', asset: { id: 'file' } }
  session.attachments.attachExisting(attachment)
  flow.selectChat({ id: 'other', mode: 'single-character', characterIds: ['sakiko'] })
  flow.setDraft('另一条对话的草稿')

  flow.consumeCommandText(session, '/s')
  expect(session.text).toBe('')
  expect(session.attachments.items.map((item) => item.attachment)).toEqual([attachment])
  expect(flow.state.draft).toBe('另一条对话的草稿')

  flow.newChat('sakiko')
  flow.setDraft('替换命令后的文字')
  flow.consumeCommandText(session, '/s')
  expect(flow.state.draft).toBe('替换命令后的文字')
})
