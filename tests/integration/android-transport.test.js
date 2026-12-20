import { afterEach, test, expect, vi } from 'vitest'
import {
  androidTransport,
  installBridge,
  mapResources
} from '../../src/renderer/src/android/bridge.js'

const origin = 'https://192.168.1.2:18421'
const base = 'https://appassets.androidplatform.net/media/local'
const access = '/api/v1/call/assets/access'
const path = '/api/v1/assets/' + 'a'.repeat(32) + '/model.json'

afterEach(() => vi.unstubAllGlobals())

test('仅将当前电脑的媒体票据转换为包内地址，保留用户文字和批次中独立的失败', () => {
  const value = { url: origin + path }
  const problem = { problem: { code: 'unavailable' } }
  const batch = { value: [{ value }, problem] }
  mapResources(access + 'Batch', batch, origin, base)
  expect(value.url).toBe(base + path)
  expect(batch.value[1]).toBe(problem)
  const text = { value: { url: origin + path } }
  mapResources('/api/v1/call/conversations/getSnapshot', text, origin, base)
  expect(text.value.url).toBe(origin + path)
  for (const url of [
    'https://example.org' + path,
    origin + '/api/v1/health',
    origin + path + '?file=x',
    origin + path + '/../../x'
  ]) {
    expect(() => mapResources(access, { value: { url } }, origin, base)).toThrow(
      '资源不属于当前电脑'
    )
  }
})

function fixture(handle) {
  const messages = []
  const bridge = {
    postMessage(message) {
      const input = JSON.parse(message)
      messages.push(input)
      const reply = handle(input, messages.length)
      if (reply)
        queueMicrotask(() => bridge.onmessage({ data: JSON.stringify({ id: input.id, ...reply }) }))
    }
  }
  vi.stubGlobal('window', Object.assign(new EventTarget(), { Sakiko: bridge }))
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('location', { origin: base })
  installBridge(bridge)
  const lost = vi.fn()
  return { transport: androidTransport('test-server', lost), lost, messages, bridge }
}

test('连接中断不重发聊天命令，回到前台只为新订阅恢复已配对的电脑', async () => {
  const { transport, messages } = fixture(({ op }, n) => {
    if (n === 1) return { error: { code: 'offline', message: '中断' } }
    if (op === 'connect') return { value: { name: '电脑' } }
    return { value: { ok: true, data: '{"value":{}}' } }
  })
  await expect(
    transport.request('/api/v1/call/conversations/createTurn', { body: {} })
  ).rejects.toThrow('中断')
  document.hidden = true
  await expect(transport.request('/api/v1/events-ticket')).rejects.toThrow('等待回到前台')
  document.hidden = false
  await transport.request('/api/v1/events-ticket')
  expect(messages.map((m) => m.op)).toEqual(['request', 'connect', 'request'])
  expect(messages[1].serverId).toBe('test-server')
})

test('撤销授权时返回连接页，已关闭的订阅不接受迟到事件', async () => {
  const { transport, lost, bridge, messages } = fixture(({ op }) =>
    op === 'request' ? { error: { code: 'unauthorized', message: '已撤销' } } : { value: true }
  )
  const socket = transport.openEvents('wss://local.test')
  const listener = vi.fn()
  socket.addEventListener('message', listener)
  const event = { socket: messages[0].socket, type: 'message', data: 'event' }
  bridge.onmessage({ data: JSON.stringify(event) })
  socket.close()
  bridge.onmessage({ data: JSON.stringify(event) })
  expect(listener).toHaveBeenCalledTimes(1)
  await expect(transport.request('/api/v1/health')).rejects.toThrow('已撤销')
  expect(lost).toHaveBeenCalledTimes(1)
})

test('离线冷启动与切回新版电脑均使用本轮认证能力，不沿用上一轮结果', async () => {
  const protocol = { version: 1, capabilities: ['chat'] }
  const { messages } = fixture(({ op }) =>
    op === 'resume'
      ? { value: { protocol, name: '电脑' } }
      : { value: { ok: true, data: '{"value":{}}' } }
  )
  const computer = { automatic: true, offline: true, fingerprint: 'pin', onCompatibility: vi.fn() }
  const transport = androidTransport('test', vi.fn(), computer)
  await transport.request('/api/v1/events-ticket')
  expect(computer.legacy).toBe(true)
  protocol.capabilities.push('offline-history', 'offline-stage', 'submission-receipt')
  await transport.request('/api/v1/events-ticket')
  expect(computer.legacy).toBe(false)
  expect(computer.onCompatibility.mock.calls).toEqual([[true], [false]])
  computer.automatic = false
  await expect(transport.request('/api/v1/events-ticket')).rejects.toThrow('连接电脑后可用')
  expect(messages.map((m) => m.op)).toEqual(['resume', 'request', 'resume', 'request'])
})
