import { expect, test, vi } from 'vitest'
import { CommandSessions } from '../../src/server/command-sessions.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

function page(sessions, run) {
  const commandSession = sessions.open(null)
  return (sequence, acknowledgedThrough = 0, material = 'same') =>
    sessions.execute(null, { commandSession, sequence, acknowledgedThrough }, material, run)
}

test('长任务跨过窗口仍共享在途结果，拒绝不会挤走原任务，完成后不重新入窗', async () => {
  const sessions = new CommandSessions({ width: 2, parallel: 2 })
  const gate = Promise.withResolvers()
  const run = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue('ok')
  const send = page(sessions, run)
  const first = send(1)
  const second = send(2)
  await expect(send(100)).rejects.toHaveProperty('problem.code', 'command_capacity')
  await second
  await expect(send(2)).resolves.toHaveProperty('value', 'ok')
  await send(4)
  const duplicate = send(1)
  await expect(send(1, 0, 'changed')).rejects.toHaveProperty('problem.code', 'request_conflict')
  gate.resolve('first')
  expect(await duplicate).toEqual(await first)
  await expect(send(1)).rejects.toHaveProperty('problem.code', 'command_expired')
  await send(3)
  expect(run).toHaveBeenCalledTimes(4)
})

test('字节预算跨页面按完成顺序回收，超大结果和过期结果不会重跑', async () => {
  const sessions = new CommandSessions({ budget: 20 })
  const run = vi.fn().mockReturnValue('你好')
  const a = page(sessions, run)
  const b = page(sessions, run)
  await a(1)
  await b(1)
  await expect(a(1)).rejects.toHaveProperty('problem.code', 'command_result_expired')
  await expect(a(1, 0, 'changed')).rejects.toHaveProperty('problem.code', 'request_conflict')
  run.mockReturnValue('x'.repeat(40))
  await a(2)
  await expect(a(2)).rejects.toHaveProperty('problem.code', 'command_result_expired')
  expect((await b(1)).value).toBe('你好')
  expect(run).toHaveBeenCalledTimes(3)
  sessions.sweep(true)
  expect(sessions.bytes).toBe(0)
})

test('过期会话不因迟到响应或旧请求而复活，序号和确认值有界', async () => {
  let now = 0
  const sessions = new CommandSessions({ now: () => now, ttl: 10 })
  const gate = Promise.withResolvers()
  const run = vi.fn().mockReturnValue(gate.promise)
  const send = page(sessions, run)
  await expect(send(-1)).rejects.toHaveProperty('problem.code', 'invalid_input')
  await expect(send(1, 2)).rejects.toHaveProperty('problem.code', 'invalid_input')
  const first = send(1)
  now = 10
  await expect(send(1)).rejects.toHaveProperty('problem.code', 'command_session_expired')
  sessions.sweep()
  gate.resolve(true)
  await first
  expect(sessions.bytes).toBe(0)
  await expect(send(1)).rejects.toHaveProperty('problem.code', 'command_session_expired')
  expect(run).toHaveBeenCalledTimes(1)
})

test('同一会话连续写入超过旧上限，已确认的结果和迟到的 ACK 不会重开窗口', async () => {
  const sessions = new CommandSessions()
  const send = page(sessions, () => true)
  for (let n = 1; n <= 10002; n++) await send(n, n - 1)
  await expect(send(1, 1)).rejects.toHaveProperty('problem.code', 'command_expired')
  expect(sessions.fifo.size).toBe(1)
})

test('两个真实 HTTP 客户端各自握手，丢包不越过空洞，显式重试之后读请求捎带累计确认', async () => {
  const saveConnection = vi.fn(async (value) => value)
  const server = await startHttpServer({ settings: { saveConnection, get: () => true } })
  const sent = []
  let opens = 0
  let drop = true
  const client = createBackendClient({
    ...server,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body)
      if (url.endsWith('command-session')) opens++
      else sent.push(body)
      const response = await fetch(url, options)
      if (drop && body.sequence === 1) {
        drop = false
        await response.text()
        throw new Error('响应丢失')
      }
      return response
    }
  })
  const other = createBackendClient(server)
  try {
    const url = server.baseUrl + '/api/v1/command-session'
    expect((await (await fetch(url, { method: 'POST' })).json()).problem.code).toBe('unauthorized')
    const requestId = client.createCommandId()
    const retry = () => client.call('settings', 'saveConnection', ['a'], { requestId })
    await Promise.all([
      expect(retry()).rejects.toThrow('响应丢失'),
      client.settings.saveConnection('b')
    ])
    expect(opens).toBe(1)
    await other.settings.saveConnection('a')
    await expect(
      other.call('settings', 'saveConnection', ['a'], { requestId })
    ).rejects.toHaveProperty('code', 'command_expired')
    await client.settings.get()
    expect(sent.at(-1).acknowledgedThrough).toBe(0)
    expect(await retry()).toBe('a')
    await client.settings.get()
    expect(sent.at(-1).acknowledgedThrough).toBe(2)
    await expect(retry()).rejects.toHaveProperty('code', 'command_expired')
    expect(saveConnection).toHaveBeenCalledTimes(3)
  } finally {
    client.close()
    other.close()
    await server.close()
  }
})

test('继续使用会话不会延长早期未确认结果的寿命', async () => {
  let now = 0
  const sessions = new CommandSessions({ now: () => now, ttl: 10 })
  const run = vi.fn(() => true)
  const send = page(sessions, run)
  await send(1)
  now = 8
  await send(2)
  now = 10
  await expect(send(1)).rejects.toHaveProperty('problem.code', 'command_result_expired')
  expect((await send(2)).value).toBe(true)
  expect(run).toHaveBeenCalledTimes(2)
})

test('会话过期时不替用户换号重发，下一次新操作才能建立新会话', async () => {
  const requests = []
  let opens = 0
  const client = createBackendClient({
    baseUrl: 'http://localhost',
    token: 'test',
    fetch: async (url, options) => {
      if (url.endsWith('/command-session'))
        return Response.json({ value: { sessionId: String(++opens) } })
      const command = JSON.parse(options.body)
      requests.push(command)
      if (command.commandSession === '1')
        return Response.json({ problem: { code: 'command_session_expired' } })
      return Response.json({
        value: true,
        command: { sequence: command.sequence, retiredThrough: 0 }
      })
    }
  })
  const requestId = client.createCommandId()
  const old = () => client.call('settings', 'saveConnection', [], { requestId })
  await expect(old()).rejects.toHaveProperty('code', 'command_session_expired')
  await expect(old()).rejects.toHaveProperty('code', 'command_expired')
  expect(opens).toBe(1)
  expect(requests).toHaveLength(1)
  await client.settings.saveConnection()
  expect(requests[1]).toMatchObject({ commandSession: '2', sequence: 1, acknowledgedThrough: 0 })
  client.close()
})
