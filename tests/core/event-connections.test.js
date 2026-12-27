import { test, expect, vi } from 'vitest'
import { EventConnections } from '../../src/server/event-connections.js'
import { sessionTTL } from '../../src/server/device-authority.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

const phone = { deviceId: 'phone', endpoint: 'https://lan.test', capabilities: ['event-takeover'] }
const attempt = (n) => ({ instance: 1, attempt: n })

test('事件顺序按已认证设备隔离，跨网卡不变，晚关闭不会误删新记录', () => {
  let time = 0
  const book = new EventConnections(() => time, 2)
  const a = vi.fn(),
    b = vi.fn()
  const releaseA = book.accept(book.order(phone, attempt(1)), a)
  const releaseB = book.accept(
    book.order({ ...phone, endpoint: 'https://vpn.test' }, attempt(2)),
    b
  )
  releaseA()
  const other = { ...phone, deviceId: 'other' }
  const releaseOther = book.accept(book.order(other, attempt(1)), vi.fn())
  expect(a).toHaveBeenCalledOnce()
  expect(b).not.toHaveBeenCalled()
  expect(() => book.order({ ...phone, deviceId: 'third' }, attempt(1))).toThrow()
  const third = book.order(phone, attempt(3))
  const releaseThird = book.accept(third, vi.fn())
  expect(b).toHaveBeenCalledOnce()
  releaseB()
  releaseThird()
  expect(() => book.accept(third, vi.fn())).toThrow()
  time = sessionTTL - 1
  book.sweep()
  expect(() => book.order(phone, attempt(2))).toThrow()
  time++
  book.sweep()
  expect(book.latest.size).toBe(1)
  releaseOther()
  book.revoke(other.deviceId)
  expect(book.latest.size).toBe(0)
})

test('不信任来访者自报的设备、代数与页面身份，旧客户端和内部入口不参与接管', () => {
  const book = new EventConnections(Date.now)
  expect(book.order(null, attempt(1))).toBeUndefined()
  expect(book.order(phone, undefined)).toBeUndefined()
  for (const n of [0, -1, 1.2, '1', 2 ** 53, null]) {
    expect(() => book.order(phone, attempt(n))).toThrow()
    expect(() => book.order(phone, { ...attempt(1), instance: n })).toThrow()
  }
  expect(() => book.order(phone, { ...attempt(1), deviceId: 'other' })).toThrow()
  expect(() => book.order({ ...phone, capabilities: [] }, attempt(1))).toThrow()
  const web = { ...phone, endpoint: 'http://lan.test' }
  expect(() => book.order(web, attempt(1))).toThrow()
  expect(() => book.order(web, { page: 'bad', attempt: 1 })).toThrow()
  expect(book.latest.size).toBe(0)
})

function fakeTransport() {
  const requests = [],
    sockets = []
  const transport = {
    async request(route, { body }) {
      expect(route).toBe('/api/v1/events-ticket')
      requests.push(body.event)
      return { ok: true, result: { value: { url: 'ws://localhost' } } }
    },
    openEvents() {
      const socket = Object.assign(new EventTarget(), {
        readyState: 0,
        send: vi.fn(),
        close(code = 1000) {
          this.readyState = 3
          this.dispatchEvent(Object.assign(new Event('close'), { code }))
        }
      })
      sockets.push(socket)
      return socket
    }
  }
  return { requests, sockets, transport }
}

test('网页多实例不共用页面号，连接中的再次唤醒合并，重连只递增尝试序号', async () => {
  const { requests, sockets, transport } = fakeTransport()
  const create = () => createBackendClient({ transport, clientId: 'same', eventInstance: 'page' })
  const a = create(),
    b = create()
  try {
    a.notices.observe(() => {})
    b.notices.observe(() => {})
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    a.retryConnection()
    expect(requests).toHaveLength(2)
    expect(requests[0].page).not.toBe(requests[1].page)
    sockets[0].close()
    a.retryConnection()
    await vi.waitFor(() => expect(sockets).toHaveLength(3))
    expect(requests[2]).toEqual({ page: requests[0].page, attempt: 2 })
    sockets[0].close(4009)
    sockets[2].close()
    a.retryConnection()
    expect(requests[3]).toEqual({ page: requests[0].page, attempt: 3 })
  } finally {
    a.close()
    b.close()
  }
})

test.each(['ticket', 'close'])('Android 实例收到 %s 接管通知后不再争抢', async (mode) => {
  const { requests, sockets, transport } = fakeTransport()
  const replaced = { code: 'connection_replaced', message: '已接管', retryable: false }
  const states = []
  if (mode === 'ticket')
    transport.request = async (route, { body }) => {
      requests.push(body.event)
      return { ok: false, result: { problem: replaced } }
    }
  const client = createBackendClient({ transport, eventInstance: 12 })
  try {
    client.observeConnection((s) => states.push(s))
    client.notices.observe(() => {})
    if (mode === 'close') {
      await vi.waitFor(() => expect(sockets).toHaveLength(1))
      sockets[0].close(4009)
    }
    await vi.waitFor(() => expect(states.at(-1).problem?.code).toBe('connection_replaced'))
    client.retryConnection()
    client.notices.observe(() => {})
    expect(requests).toEqual([{ instance: 12, attempt: 1 }])
  } finally {
    client.close()
  }
})
