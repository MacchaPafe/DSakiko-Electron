import { once } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { failure } from '../../src/backend/core/support.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

const cleanup = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})
async function serve(observe) {
  const server = await startHttpServer({ conversations: { observe } })
  cleanup.push(() => server.close())
  return server
}
async function connect(server) {
  const response = await fetch(server.baseUrl + '/api/v1/events-ticket', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + server.token }
  })
  const { value } = await response.json()
  const socket = new WebSocket(value.url)
  cleanup.push(() => socket.terminate())
  await once(socket, 'open')
  return socket
}

test('无效订阅释放占位；旧订阅的迟到回调和错误不会落到复用相同编号的新订阅上', async () => {
  const late = Promise.withResolvers()
  let original
  const server = await serve(async (key, listener) => {
    if (key === 'gone') throw failure('chat_unavailable', '对话不可用')
    if (key === 'slow') {
      original = listener
      return late.promise
    }
    listener({ key })
    return () => {}
  })
  const socket = await connect(server)
  const send = (id, key) =>
    socket.send(
      JSON.stringify({ id, key, kind: key ? 'subscribe' : 'unsubscribe', topic: 'conversation' })
    )
  async function subscribe(id, key) {
    const response = once(socket, 'message')
    send(id, key)
    return JSON.parse((await response)[0].toString())
  }
  expect(await subscribe('A', 'gone')).toMatchObject({
    kind: 'subscription-error',
    id: 'A',
    problem: { code: 'chat_unavailable' }
  })
  send('A', 'slow')
  send('A')
  expect(await subscribe('A', 'live')).toMatchObject({
    kind: 'snapshot',
    id: 'A',
    snapshot: { key: 'live' }
  })
  original({ key: 'stale' })
  late.reject(failure('chat_unavailable', '旧订阅失败'))
  expect(await subscribe('B', 'other')).toMatchObject({ kind: 'snapshot', id: 'B' })
  // A 仍占用自己的位置，重复登记不会删除它。
  expect(await subscribe('A', 'duplicate')).toMatchObject({
    kind: 'problem',
    problem: { code: 'invalid_input' }
  })
})

test('客户端把错误交给对应订阅，正常订阅、连接状态和后续同编号订阅不受影响', async () => {
  const listeners = new Map()
  const server = await serve(async (key, listener) => {
    if (key === 'gone') throw failure('chat_unavailable', '对话不可用')
    listeners.set(key, listener)
    listener({ key })
    return () => listeners.delete(key)
  })
  const ids = ['A', 'B', 'A']
  const client = createBackendClient({ ...server, WebSocket, randomId: () => ids.shift() })
  cleanup.push(() => client.close())
  const states = []
  client.observeConnection((state) => states.push(state))
  const problem = vi.fn()
  const stop = client.conversations.observe('gone', vi.fn(), { onProblem: problem })
  const other = vi.fn()
  client.conversations.observe('other', other)
  await expect.poll(() => problem.mock.calls.length).toBe(1)
  expect(problem.mock.calls[0][0].code).toBe('chat_unavailable')
  const live = vi.fn()
  client.conversations.observe('live', live)
  stop()
  await expect.poll(() => live.mock.calls.length).toBe(1)
  listeners.get('other')({ key: 'updated' })
  await expect.poll(() => other.mock.lastCall?.[0].key).toBe('updated')
  expect(states.some((state) => state.problem)).toBe(false)
  expect(states.at(-1).connected).toBe(true)
  expect(listeners.has('live')).toBe(true)
})
