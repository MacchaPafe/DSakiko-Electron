import { afterEach, test, expect, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, X509Certificate } from 'node:crypto'
import { signer, request } from '../device-client.js'
import http from 'node:http'
import { generate } from 'selfsigned'
import { once } from 'node:events'
import WebSocket from 'ws'
import { startHttpServer } from '../../src/server/http-server.js'
import { authenticationMessage, parseDeviceLink } from '../../src/shared/contracts/device-auth.js'
import {
  createDeviceSession,
  requestPairing,
  createDeviceExchange
} from '../../src/renderer/src/backend/device-session.js'
import { createHttpTransport } from '../../src/renderer/src/backend/transport.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

const cleanups = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-device-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  let clock = Date.now()
  const now = () => clock
  const backend = {
    notices: { dismiss: vi.fn(() => true), list: () => [] },
    assets: {
      inspect: async () => ({ kind: 'file' }),
      createTemporaryOwner: async () => crypto.randomUUID(),
      readForAccess: async () => ({ info: { mediaType: 'text/plain' }, bytes: Buffer.from('ok') }),
      releaseWhenPossible: vi.fn(async () => {})
    },
    imports: {
      createDraft: async () => ({ draftId: crypto.randomUUID() }),
      discardDraft: vi.fn(async () => {}),
      renewDraft: async () => {}
    },
    recognition: { getState: () => ({ requestId: null }) }
  }
  async function start() {
    const server = await startHttpServer(backend, { deviceRoot: root, now })
    let closed = false
    const close = async () => {
      if (!closed) {
        closed = true
        await server.close()
      }
    }
    cleanups.push(close)
    const admin = server.manageDevices
    const { cert: ca } = JSON.parse(await readFile(join(root, 'identity.json'), 'utf8'))
    if (!(await admin('list')).native.network.enabled)
      await admin('configureNative', {
        enabled: true,
        interfaces: [''],
        alternative: true
      })
    const invite = async () => parseDeviceLink((await admin('inviteNative')).native.invitation.link)
    const qr = await invite()
    const { serverId, endpoint } = qr
    const key = new X509Certificate(ca).publicKey.export({ format: 'der', type: 'spki' })
    expect(qr.fingerprint).toBe(createHash('sha256').update(key).digest('base64url'))
    async function post(route, body = {}, token) {
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = 'Bearer ' + token
      const result = await request(ca, endpoint + '/api/v1/' + route, {
        method: 'POST',
        body: JSON.stringify(body),
        headers
      })
      return result.json()
    }
    const exchange = vi.fn(
      createDeviceExchange(endpoint, (url, options) => request(ca, url, options))
    )
    const session = (deviceId, key) =>
      createDeviceSession({ serverId, deviceId, signer: key, exchange, now })
    async function pair(invitation = qr) {
      const key = await signer()
      const { deviceId } = await requestPairing(exchange, key, invitation, '同名手机')
      await admin('approve', deviceId)
      return { deviceId, key, session: session(deviceId, key) }
    }
    return {
      root,
      server,
      ca,
      close,
      admin,
      qr,
      post,
      invite,
      exchange,
      session,
      pair,
      backend,
      start,
      advance: (ms) => {
        clock += ms
      }
    }
  }
  return start()
}

test('重复读取复用连接码，到期才换码，临近到期的申请仍有完整的确认时间', async () => {
  const { admin, qr, invite, exchange, advance } = await fixture()
  const [a, b] = await Promise.all([admin('inviteNative'), admin('inviteNative')])
  expect(a.native.invitation.id).toBe(b.native.invitation.id)
  expect(a.native.invitation.expiresAt).toBe(qr.expiresAt)
  advance(120001)
  const next = await invite()
  expect(next.invitation === qr.invitation).toBe(false)
  const key = await signer()
  await expect(requestPairing(exchange, key, qr, '手机')).rejects.toMatchObject({
    code: 'pairing_expired'
  })
  advance(119999)
  const first = await requestPairing(exchange, key, next, '手机')
  expect(first.expiresAt).toBe(next.expiresAt - 1 + 120000)
  advance(2000)
  expect(await requestPairing(exchange, key, next, '手机')).toEqual(first)
  expect((await admin('inviteNative')).native.invitation.pending.deviceId).toBe(first.deviceId)
  await admin('approve', first.deviceId)
  await expect(requestPairing(exchange, key, next, '手机')).rejects.toMatchObject({
    code: 'pairing_expired'
  })
})

test('邀请仅限一次，签名、竞争申请、过期和迟到审批都不能替换待批准的设备', async () => {
  const { admin, qr, invite, exchange, advance } = await fixture()
  const first = await signer()
  const input = { ...first, sign: async () => '' }
  await expect(requestPairing(exchange, input, qr, '手机')).rejects.toMatchObject({
    code: 'unauthorized'
  })
  const pending = await requestPairing(exchange, first, qr, '手机')
  expect((await admin('list')).native.invitation.link).toBeNull()
  await expect(
    exchange('challenge', { serverId: qr.serverId, deviceId: pending.deviceId })
  ).rejects.toMatchObject({ code: 'pairing_pending' })
  await expect(requestPairing(exchange, await signer(), qr, '手机')).rejects.toMatchObject({
    code: 'pairing_conflict'
  })
  await expect(admin('approve', pending.deviceId)).rejects.toThrow()
  const second = await requestPairing(exchange, first, await invite(), '手机')
  await expect(admin('approve', pending.deviceId)).rejects.toThrow()
  advance(120001)
  await expect(admin('approve', second.deviceId)).rejects.toThrow()
  expect((await admin('list')).devices).toEqual([])
})

test('并发签名登录只有一次成功，错误密钥、旧挑战、旧会话和重启均按身份边界处理', async () => {
  const f = await fixture()
  const { deviceId, key, session } = await f.pair()
  const { serverId } = f.qr
  const input = { serverId, deviceId, ...(await f.exchange('challenge', { serverId, deviceId })) }
  input.signature = await key.sign(authenticationMessage(input))
  const attempts = await Promise.allSettled([
    f.exchange('session', input),
    f.exchange('session', input)
  ])
  expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  await expect(f.session(deviceId, await signer()).getToken()).rejects.toMatchObject({
    code: 'unauthorized'
  })
  const expired = { serverId, deviceId, ...(await f.exchange('challenge', { serverId, deviceId })) }
  f.advance(60001)
  await expect(
    f.exchange('session', { ...expired, signature: await key.sign(authenticationMessage(expired)) })
  ).rejects.toMatchObject({ code: 'unauthorized' })
  f.exchange.mockClear()
  const [a, b] = await Promise.all([session.getToken(), session.getToken()])
  expect(a).toBe(b)
  expect(f.exchange).toHaveBeenCalledTimes(2)
  const data = await readFile(join(f.root, 'devices.json'), 'utf8')
  expect(data).not.toContain(a)
  expect(data).not.toContain(f.qr.invitation)
  await f.close()
  const next = await f.start()
  expect(next.qr.serverId).toBe(serverId)
  expect(next.qr.fingerprint).toBe(f.qr.fingerprint)
  expect((await next.post('command-session', {}, a)).problem.code).toBe('unauthorized')
  const fresh = await next.session(deviceId, key).getToken()
  expect((await next.post('command-session', {}, fresh)).value.sessionId).toBeTruthy()
})

test('本机按设备编号改名，允许重名，已有会话、重连和重启均保留身份', async () => {
  const f = await fixture()
  const a = await f.pair()
  const b = await f.pair(await f.invite())
  const token = await a.session.getToken()
  const rename = (deviceId, name) => f.admin('rename', { deviceId, name })
  const before = (await f.admin('list')).devices
  for (const name of ['', '  ', 'a\nb', 'a'.repeat(65), false]) {
    await expect(rename(a.deviceId, name)).rejects.toThrow()
  }
  await expect(rename('unknown', '设备')).rejects.toThrow()
  expect((await f.admin('list')).devices).toEqual(before)
  const renamed = await rename(a.deviceId, '我的手机')
  expect(renamed.devices).toEqual([{ ...before[0], name: '我的手机' }, before[1]])
  await rename(b.deviceId, '我的手机')
  expect((await f.post('command-session', {}, token)).value.sessionId).toBeTruthy()
  expect((await f.post('call/devices/rename', {}, token)).problem.code).toBe('method_not_found')
  expect(await f.session(a.deviceId, a.key).getToken()).toBeTruthy()
  await f.close()
  const restarted = await f.start()
  expect((await restarted.admin('list')).devices).toEqual(
    before.map((item) => ({ ...item, name: '我的手机' }))
  )
  expect(await restarted.session(a.deviceId, a.key).getToken()).toBeTruthy()
  await restarted.admin('revoke', a.deviceId)
  await expect(
    restarted.admin('rename', { deviceId: a.deviceId, name: '旧设备' })
  ).rejects.toThrow()
  expect((await restarted.admin('list')).devices).toHaveLength(1)
})

test('续期保留命令窗口，其他设备和本机令牌不能冒用会话，管理操作仅限 IPC', async () => {
  const f = await fixture()
  const a = await f.pair()
  const b = await f.pair(await f.invite())
  const token = await a.session.getToken()
  const other = await b.session.getToken()
  const { sessionId } = (await f.post('command-session', {}, token)).value
  const command = { args: ['demo'], requestId: 'abc', sequence: 1, commandSession: sessionId }
  const route = 'call/notices/dismiss'
  expect((await f.post(route, command, token)).value).toBe(true)
  expect((await f.post(route, command, other)).problem.code).toBe('command_session_expired')
  expect((await f.post('command-session', {}, f.server.token)).problem.code).toBe('unauthorized')
  expect((await f.post('call/devices/approve', {}, token)).problem.code).toBe('method_not_found')
  f.advance(901000)
  expect((await f.post(route, command, token)).problem.code).toBe('unauthorized')
  const renewed = await a.session.getToken()
  expect((await f.post(route, command, renewed)).value).toBe(true)
  expect(f.backend.notices.dismiss).toHaveBeenCalledOnce()
  const transport = createHttpTransport({
    session: a.session,
    baseUrl: f.qr.endpoint,
    fetch: (url, opts) => request(f.ca, url, opts)
  })
  const client = createBackendClient({ transport })
  expect((await client.health()).status).toBe('running')
  expect(await client.notices.list()).toEqual([])
  await client.notices.dismiss('new')
  f.advance(901000)
  await client.notices.dismiss('next')
  expect(f.backend.notices.dismiss).toHaveBeenCalledTimes(3)
  client.close()
})

test('撤销同时关闭 WSS、废弃未使用票据和资源，其他设备继续正常使用', async () => {
  const f = await fixture()
  const a = await f.pair()
  const b = await f.pair(await f.invite())
  const token = await a.session.getToken()
  const other = await b.session.getToken()
  const getTicket = async () => (await f.post('events-ticket', {}, token)).value.url
  expect(f.server.deviceStatus()).toEqual({ phone: 'running', webUI: 'off', connected: 0 })
  const socket = new WebSocket(await getTicket(), { ca: f.ca })
  await once(socket, 'open')
  const secondSocket = new WebSocket(await getTicket(), { ca: f.ca })
  await once(secondSocket, 'open')
  expect(f.server.deviceStatus().connected).toBe(1)
  const ticket = await getTicket()
  const { url, leaseId } = (await f.post('call/assets/access', { args: [{ id: 'abc' }] }, token))
    .value
  const { sessionId } = (await f.post('command-session', {}, token)).value
  const { draftId } = (
    await f.post(
      'call/assets/createDraft',
      { args: [], requestId: 'draft', sequence: 1, commandSession: sessionId },
      token
    )
  ).value
  const renew = await f.post(
    'call/assets/renewLeases',
    {
      args: [
        [
          { id: draftId, kind: 'draft' },
          { id: leaseId, kind: 'access' }
        ]
      ]
    },
    other
  )
  expect(renew.value.map((i) => i.problem.code)).toEqual(['lease_expired', 'asset_access_expired'])
  expect(await (await request(f.ca, url)).text()).toBe('ok')
  const closed = once(socket, 'close')
  await f.admin('revoke', a.deviceId)
  await closed
  expect(f.server.deviceStatus().connected).toBe(0)
  expect((await request(f.ca, url)).ok).toBe(false)
  expect(f.backend.assets.releaseWhenPossible).toHaveBeenCalledOnce()
  expect(f.backend.imports.discardDraft).toHaveBeenCalledWith(draftId)
  await expect(once(new WebSocket(ticket, { ca: f.ca }), 'open')).rejects.toThrow('401')
  expect((await f.post('command-session', {}, token)).problem.code).toBe('unauthorized')
  await expect(f.session(a.deviceId, a.key).getToken()).rejects.toMatchObject({
    code: 'unauthorized'
  })
  expect((await f.post('command-session', {}, other)).value.sessionId).toBeTruthy()
})

test('设备身份损坏不会换钥，主窗口仍可使用本机通道', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-broken-device-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'identity.json')
  await writeFile(path, 'broken')
  const onDeviceError = vi.fn()
  const server = await startHttpServer({}, { deviceRoot: root, onDeviceError })
  cleanups.push(() => server.close())
  expect(onDeviceError).toHaveBeenCalledOnce()
  expect(server.manageDevices).toBeUndefined()
  const client = createBackendClient(server)
  expect((await client.health()).status).toBe('running')
  client.close()
  expect(await readFile(path, 'utf8')).toBe('broken')
})

test('入队后撤销不重发已受理业务，等待中的资源分配也不能留下票据', async () => {
  const f = await fixture()
  const a = await f.pair()
  const token = await a.session.getToken()
  let release, signal
  const started = new Promise((resolve) => {
    signal = resolve
  })
  f.backend.assets.createTemporaryOwner = () =>
    new Promise((resolve) => {
      release = resolve
      signal()
    })
  const pending = f.post('call/assets/access', { args: [{ id: 'abc' }] }, token)
  await started
  await f.admin('revoke', a.deviceId)
  release('access:test')
  expect((await pending).problem.code).toBe('unauthorized')
  expect(f.backend.assets.releaseWhenPossible).toHaveBeenCalledWith('access:test')
})

test('传输边界支持注入本机桥，认证失效不会在后台重发写命令', async () => {
  const request = vi.fn(async (route) => {
    if (route.endsWith('/command-session'))
      return { ok: true, result: { value: { sessionId: 'one' } } }
    return { ok: false, result: { problem: { code: 'unauthorized', message: 'expired' } } }
  })
  const client = createBackendClient({ transport: { request } })
  await expect(client.notices.dismiss('abc')).rejects.toMatchObject({ code: 'unauthorized' })
  expect(request).toHaveBeenCalledTimes(2)
  client.close()
  expect(() => createDeviceExchange('http://127.0.0.1:3000')).toThrow()
})

test('两个上传名额按认证设备计算，续期不能绕过，其他设备独立提交', async () => {
  const f = await fixture()
  const first = await f.pair()
  const second = await f.pair(await f.invite())
  const token = await first.session.getToken()
  const renewed = await f.session(first.deviceId, first.key).getToken()
  const other = await second.session.getToken()
  const a = (await f.post('command-session', {}, token)).value.sessionId
  const b = (await f.post('command-session', {}, other)).value.sessionId
  let release
  const held = new Promise((resolve) => {
    release = resolve
  })
  f.backend.imports.importAsset = vi.fn(async (source) => {
    if (source.name === 'pending') await held
    return { id: 'ok' }
  })
  function send(credential, commandSession, sequence, name) {
    return f.post(
      'call/assets/upload',
      {
        commandSession,
        sequence,
        requestId: String(sequence),
        args: [
          { name, mediaType: 'application/octet-stream', purpose: 'attachment', base64: 'YQ==' }
        ]
      },
      credential
    )
  }
  const uploads = [send(token, a, 1, 'pending'), send(token, a, 2, 'pending')]
  try {
    await vi.waitFor(() => expect(f.backend.imports.importAsset).toHaveBeenCalledTimes(2))
    expect((await send(renewed, a, 3, 'other')).problem.code).toBe('upload_capacity')
    expect((await send(other, b, 1, 'other')).value.id).toBe('ok')
  } finally {
    release()
    await Promise.all(uploads)
  }
  expect((await send(renewed, a, 3, 'other')).value.id).toBe('ok')
})

test('过期的 WSS 连接不再交付事件，换令牌可以重新建立订阅', async () => {
  const f = await fixture()
  const a = await f.pair()
  const connect = async () => {
    const { value } = await f.post('events-ticket', {}, await a.session.getToken())
    const ws = new WebSocket(value.url, { ca: f.ca })
    await once(ws, 'open')
    return ws
  }
  let publish
  const dispose = vi.fn()
  f.backend.notices.observe = (listener) => {
    publish = listener
    listener({ notices: [] })
    return dispose
  }
  async function subscribe(ws) {
    const received = once(ws, 'message')
    ws.send(JSON.stringify({ id: 'one', kind: 'subscribe', topic: 'notices' }))
    const [bytes] = await received
    expect(JSON.parse(bytes.toString()).snapshot).toEqual({ notices: [] })
  }
  const socket = await connect()
  await subscribe(socket)
  const listener = vi.fn()
  socket.on('message', listener)
  f.advance(901000)
  const closed = once(socket, 'close')
  publish({ notices: [{}] })
  await closed
  expect(listener).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  const next = await connect()
  await subscribe(next)
  next.close()
})

test('配对会话拒绝明文地址、降级的事件连接和另一台服务器的票据', () => {
  const session = { getToken: vi.fn() }
  expect(() => createHttpTransport({ session, baseUrl: 'http://127.0.0.1:8000' })).toThrow()
  const transport = createHttpTransport({ session, baseUrl: 'https://127.0.0.1:8000' })
  expect(() => transport.openEvents('ws://127.0.0.1:8000/api/v1/events')).toThrow()
  expect(() => transport.openEvents('wss://127.0.0.1:8001/api/v1/events')).toThrow()
  expect(session.getToken).not.toHaveBeenCalled()
})

test.each(['release', 'revoke'])('已建立读取保护的纹理遇到 %s 时按授权边界完成', async (action) => {
  const f = await fixture()
  const a = await f.pair()
  const token = await a.session.getToken()
  const { url, leaseId } = (
    await f.post('call/assets/access', { args: [{ id: 'texture' }] }, token)
  ).value
  let finish, signal
  const started = new Promise((resolve) => {
    signal = resolve
  })
  const content = new Promise((resolve) => {
    finish = resolve
  })
  f.backend.assets.readForAccess = async () => {
    signal()
    await content
    return { info: { mediaType: 'image/png' }, bytes: Buffer.from('texture') }
  }
  const reading = request(f.ca, url)
  await started
  try {
    if (action === 'revoke') await f.admin('revoke', a.deviceId)
    else await f.post('call/assets/releaseAccess', { args: [leaseId] }, token)
  } finally {
    finish()
  }
  const result = await reading
  if (action === 'release') expect(await result.text()).toBe('texture')
  else expect((await result.json()).problem.code).toBe('asset_access_expired')
  expect((await request(f.ca, url)).ok).toBe(false)
})

test('未监听的网卡地址不能签发邀请，刷新选项不会更换已有的链接', async () => {
  const { admin } = await fixture()
  const { addresses, invitation } = (await admin('list')).native
  expect(addresses.filter((a) => a.available).map((a) => a.address)).toEqual(['127.0.0.1'])
  expect((await admin('refresh')).native.invitation.link === invitation.link).toBe(true)
  await admin('cancel', invitation.id)
  await expect(admin('inviteNative', '192.168.1.10')).rejects.toMatchObject({
    problem: { code: 'address_unavailable' }
  })
  expect((await admin('list')).native.invitation).toBeNull()
  expect(
    parseDeviceLink((await admin('inviteNative', '127.0.0.1')).native.invitation.link).endpoint
  ).toMatch(/^https:\/\/127\.0\.0\.1:/)
})

test('网页、原生和内部三个入口不能混用令牌或票据，关闭后必须重新签名', async () => {
  const f = await fixture()
  const { serverId } = f.qr
  const { session, deviceId: phoneId } = await f.pair()
  const {
    network: { webOrigin }
  } = await f.admin('configure', {
    enabled: true,
    confirmed: true,
    address: '127.0.0.1',
    alternative: true
  })
  const invite = parseDeviceLink((await f.admin('invite')).invitation.link)
  const key = await signer()
  const post = async (route, body, token, origin = webOrigin) => {
    const response = await fetch(webOrigin + '/api/v1/' + route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(origin && { Origin: origin }),
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify(body)
    })
    return response.json()
  }
  expect((await post('auth/challenge', { deviceId: phoneId, serverId })).problem.code).toBe(
    'unauthorized'
  )
  const exchange = async (action, input) => (await post('auth/' + action, input)).value
  const { deviceId } = await requestPairing(exchange, key, invite, '网页')
  await f.admin('approve', deviceId)
  expect((await f.post('auth/challenge', { deviceId, serverId })).problem.code).toBe('unauthorized')
  for (const origin of [null, 'null', f.qr.endpoint, 'https://example.org'])
    expect((await post('auth/challenge', { deviceId, serverId }, '', origin)).problem.code).toBe(
      'forbidden_origin'
    )
  const token = await createDeviceSession({ deviceId, serverId, signer: key, exchange }).getToken()
  const tls = await session.getToken()
  for (const bad of [tls, f.server.token])
    expect((await post('command-session', {}, bad)).problem.code).toBe('unauthorized')
  expect((await f.post('command-session', {}, token)).problem.code).toBe('unauthorized')
  const { value } = await post('call/assets/access', { args: [{ id: 'web' }] }, token)
  expect(new URL(value.url).origin).toBe(webOrigin)
  expect((await request(f.ca, f.qr.endpoint + new URL(value.url).pathname)).ok).toBe(false)
  expect(await (await fetch(value.url)).text()).toBe('ok')
  expect((await post('call/devices/approve', {}, token)).problem.code).toBe('method_not_found')
  const sessionId = (await post('command-session', {}, token)).value.sessionId
  expect(sessionId).toBeTruthy()
  const verifyWindow = async (credential) =>
    (await post('events-ticket', { commandSession: sessionId }, credential)).value
      .commandSessionExpired
  expect(await verifyWindow(token)).toBe(false)
  // 两个标签页共用网页身份，只有重连的页面替换自己的旧连接。
  const connectPage = async (page, attempt) => {
    const { value } = await post('events-ticket', { event: { page, attempt } }, token)
    const socket = new WebSocket(value.url, { origin: webOrigin })
    await once(socket, 'open')
    return socket
  }
  const page = crypto.randomUUID()
  const first = await connectPage(page, 1)
  const sibling = await connectPage(crypto.randomUUID(), 1)
  const replaced = once(first, 'close')
  const freshPage = await connectPage(page, 2)
  expect((await replaced)[0]).toBe(4009)
  expect(sibling.readyState).toBe(WebSocket.OPEN)
  expect(f.server.deviceStatus().connected).toBe(1)
  for (const socket of [freshPage, sibling]) {
    const closed = once(socket, 'close')
    socket.close()
    await closed
  }
  await f.invite()
  const [off, on] = await Promise.all([
    f.admin('configure', { enabled: false }),
    f.admin('configure', { enabled: true })
  ])
  expect(off.network.running).toBe(false)
  expect(on.network.webOrigin).toBe(webOrigin)
  expect(on.invitation).toBeNull()
  expect((await post('command-session', {}, token)).problem.code).toBe('unauthorized')
  expect((await f.post('command-session', {}, tls)).value.sessionId).toBeTruthy()
  // 共用二维码在关闭任一端时失效，已登录的另一端继续工作。
  expect(on.native.invitation).toBeNull()
  expect((await fetch(value.url)).ok).toBe(false)
  const fresh = await createDeviceSession({ deviceId, serverId, signer: key, exchange }).getToken()
  expect(await verifyWindow(fresh)).toBe(true)
  expect((await post('command-session', {}, fresh)).value.sessionId).not.toBe(sessionId)
  await f.admin('configureNative', { enabled: false })
  expect((await post('command-session', {}, fresh)).value.sessionId).toBeTruthy()
})

test('默认关闭，经本人确认后开启。端口冲突互不影响，替代端口重启后沿用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-ports-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'index.html'), 'web-only')
  const server = await startHttpServer({}, { deviceRoot: root, webRoot: root })
  cleanups.push(() => server.close())
  const admin = server.manageDevices
  expect((await admin('list')).network).toMatchObject({
    webPort: 18420,

    enabled: false,
    single: true,
    running: false
  })
  await expect(admin('invite')).rejects.toThrow()
  await expect(admin('configure', { enabled: true })).rejects.toMatchObject({
    problem: { code: 'confirmation_required' }
  })
  const { network } = await admin('configure', {
    enabled: true,
    address: '127.0.0.1',
    confirmed: true,
    alternative: true
  })
  const { webOrigin } = network
  const { native } = await admin('configureNative', {
    enabled: true,
    interfaces: [''],
    alternative: true
  })
  const { tlsPort } = native.network
  const page = await fetch(webOrigin + '/connect')
  expect(await page.text()).toBe('web-only')
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  for (const path of [
    '/identity.json',
    '/assets/%2e%2e/identity.json',
    '/assets/bad.js.map',
    '/main/index.js'
  ])
    expect((await fetch(webOrigin + path)).status).toBe(404)
  await admin('configureNative', { enabled: false })
  const conflict = http.createServer()
  conflict.listen(tlsPort, '127.0.0.1')
  await once(conflict, 'listening')
  cleanups.push(() => new Promise((resolve) => conflict.close(resolve)))
  const blocked = await admin('configureNative', { enabled: true })
  expect(blocked.native.network.running).toBe(false)
  expect(blocked.native.addresses.find((item) => !item.name).error).toBe('port_conflict')
  expect(await (await fetch(webOrigin + '/connect')).text()).toBe('web-only')
  const replacement = await admin('configureNative', { alternative: true })
  expect(replacement.native.network.running).toBe(true)
  expect(replacement.native.network.tlsPort).not.toBe(tlsPort)
  await admin('configure', { enabled: false })
  await admin('configureNative', { enabled: false })
  const next = await startHttpServer({}, { deviceRoot: root })
  cleanups.push(() => next.close())
  const saved = await next.manageDevices('list')
  expect(saved.network).toMatchObject({ enabled: false, webPort: network.webPort })
  expect(saved.native.network).toMatchObject({
    enabled: false,
    tlsPort: replacement.native.network.tlsPort
  })
})

test('旧测试身份须经桌面主动升级，保留旧文件，重启沿用新身份', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-old-device-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const pem = await generate([{ name: 'commonName', value: 'test' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256'
  })
  const old = JSON.stringify({ key: pem.private, cert: pem.cert, serverId: crypto.randomUUID() })
  await writeFile(join(root, 'identity.json'), old)
  const server = await startHttpServer({}, { deviceRoot: root })
  cleanups.push(() => server.close())
  const admin = server.manageDevices
  expect((await admin('list')).legacy).toBe(true)
  await expect(admin('invite')).rejects.toThrow()
  expect((await admin('upgrade')).network.enabled).toBe(false)
  expect(await readFile(join(root, 'identity.json'), 'utf8')).toBe(old)
  const path = join(root, 'p384', 'identity.json')
  const identity = JSON.parse(await readFile(path, 'utf8'))
  expect(new X509Certificate(identity.cert).publicKey.asymmetricKeyDetails.namedCurve).toBe(
    'secp384r1'
  )
  const next = await startHttpServer({}, { deviceRoot: root })
  cleanups.push(() => next.close())
  expect((await next.manageDevices('list')).network.enabled).toBe(false)
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(identity)
})

test('原生单开时完成配对，认证后协商共同协议，缺失或不兼容时不签发令牌', async () => {
  const f = await fixture()
  expect((await f.admin('list')).network.running).toBe(false)
  await expect(f.admin('invite')).rejects.toMatchObject({
    problem: { code: 'address_unavailable' }
  })
  const { deviceId, key } = await f.pair()
  async function attempt(protocol) {
    const serverId = f.qr.serverId
    const input = { deviceId, serverId, ...(await f.exchange('challenge', { serverId, deviceId })) }
    const signature = await key.sign(authenticationMessage(input))
    return f.post('auth/session', { ...input, signature, protocol })
  }
  for (const invalid of [undefined, {}, { minimum: 2, maximum: 1, capabilities: [] }]) {
    const result = await attempt(invalid)
    expect(result.problem.code).toBe('invalid_protocol')
    expect(result.value).toBeUndefined()
  }
  const incompatible = await attempt({ minimum: 2, maximum: 3, capabilities: [] })
  expect(incompatible.problem.code).toBe('update_desktop')
  expect(incompatible.value).toBeUndefined()
  const { value } = await attempt({
    minimum: 1,
    maximum: 3,
    capabilities: ['chat', 'offline-sync', 'future']
  })
  expect(value.protocol).toEqual({ minimum: 1, maximum: 1, version: 1, capabilities: ['chat'] })
  expect((await f.post('command-session', {}, value.accessToken)).value.sessionId).toBeTruthy()
})

test('共用二维码分离签名凭据，首个有效申请锁定入口，关闭另一端保留审批', async () => {
  const f = await fixture()
  const {
    network: { webOrigin }
  } = await f.admin('configure', {
    enabled: true,
    confirmed: true,
    address: '127.0.0.1',
    alternative: true
  })
  const both = await f.admin('invite')
  const link = both.invitation.link
  expect(link).toBe(both.native.invitation.link)
  expect(link).toBe((await f.admin('inviteNative')).native.invitation.link)
  const webLink = parseDeviceLink(link)
  const nativeLink = parseDeviceLink(link, 'native')
  expect(nativeLink.endpoint).toBe(f.qr.endpoint)
  expect(nativeLink.fingerprint).toBe(f.qr.fingerprint)
  expect(webLink.endpoint).toBe(webOrigin)
  expect(webLink.invitation).not.toBe(nativeLink.invitation)
  const webKey = await signer()
  const webExchange = async (action, input) => {
    const response = await fetch(webOrigin + '/api/v1/auth/' + action, {
      method: 'POST',
      headers: { Origin: webOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    })
    const { value, problem } = await response.json()
    if (problem) throw Object.assign(new Error(problem.message), problem)
    return value
  }
  await expect(requestPairing(webExchange, webKey, nativeLink, '手机')).rejects.toMatchObject({
    code: 'pairing_expired'
  })
  await expect(requestPairing(f.exchange, webKey, webLink, '网页')).rejects.toMatchObject({
    code: 'pairing_expired'
  })
  const web = await requestPairing(webExchange, webKey, webLink, '网页')
  await expect(
    requestPairing(f.exchange, await signer(), nativeLink, '手机')
  ).rejects.toMatchObject({
    code: 'pairing_expired'
  })
  const pending = await f.admin('inviteNative')
  expect(pending.invitation.pending).toMatchObject({ deviceId: web.deviceId, kind: 'web' })
  expect(pending.native.invitation).toBeNull()
  const stopped = await f.admin('configureNative', { enabled: false })
  expect(stopped.invitation).toEqual(pending.invitation)
  expect((await f.admin('approve', web.deviceId)).devices[0].kind).toBe('web')
  await f.admin('configureNative', { enabled: true })
  const next = (await f.admin('inviteNative')).native.invitation.link
  expect(next).not.toBe(link)
  const phoneKey = await signer()
  const phone = await requestPairing(f.exchange, phoneKey, parseDeviceLink(next, 'native'), '手机')
  expect((await f.admin('list')).native.invitation.pending.kind).toBe('native')
  await expect(
    requestPairing(webExchange, await signer(), parseDeviceLink(next), '网页')
  ).rejects.toMatchObject({
    code: 'pairing_expired'
  })
  await f.admin('configureNative', { enabled: false })
  await expect(f.admin('approve', phone.deviceId)).rejects.toMatchObject({
    problem: { code: 'pairing_expired' }
  })
})

test('附近连接只在页面可见时受理，核对双方数字后批准，扫码邀请独立保留', async () => {
  const f = await fixture()
  const { serverId, fingerprint, invitation } = f.qr
  const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest()
  const key = await signer()
  const name = '测试手机'
  const nonce = crypto.getRandomValues(new Uint8Array(32))
  const salt = Buffer.from(nonce).toString('base64url')
  const identity = [serverId, fingerprint, key.publicKey, name, salt]
  const commitment = hash(['dsakiko/nearby/commit/v1', ...identity]).toString('base64url')
  const send = (step, body = {}) => f.post('auth/nearby', { step, serverId, fingerprint, ...body })
  const begin = () => send('begin', { commitment, name, publicKey: key.publicKey })
  const watch = () => f.admin('watchNearby')
  expect((await send('hello')).value).toEqual({ version: 1, ready: false })
  expect((await begin()).value.waiting).toBe(true)
  await watch()
  expect((await send('hello')).value).toMatchObject({ serverId, ready: true })
  const request = (await begin()).value
  expect((await begin()).value.waiting).toBe(true)
  const transcript = [...identity, request.id, request.challenge]
  const signature = await key.sign(JSON.stringify(['dsakiko/nearby/proof/v1', ...transcript]))
  const proof = { id: request.id, signature, nonce: salt }
  expect((await send('confirm', { ...proof, nonce: 'A'.repeat(43) })).problem).toBeTruthy()
  expect((await send('confirm', { ...proof, signature: 'A'.repeat(128) })).problem).toBeTruthy()
  expect((await f.admin('list')).nearby).toBeNull()
  const result = (await send('confirm', proof)).value
  expect(result.digits).toBeUndefined()
  const shown = (await f.admin('list')).nearby
  expect(shown.digits).toBe(
    String(hash(['dsakiko/nearby/compare/v1', ...transcript]).readUInt32BE(0) % 1000000).padStart(
      6,
      '0'
    )
  )
  expect(shown.pending.deviceId).toBe(result.deviceId)
  expect(
    (await f.post('auth/challenge', { serverId, deviceId: result.deviceId })).problem.code
  ).toBe('pairing_pending')
  await f.admin('approve', result.deviceId)
  expect(await f.session(result.deviceId, key).getToken()).toBeTruthy()
  expect((await f.invite()).invitation).toBe(invitation)
  expect((await send('confirm', proof)).problem).toBeTruthy()
})

test('离开连接页、拒绝、取消、超期、关闭发现都不会留下可批准的附近申请', async () => {
  const f = await fixture()
  const { serverId, fingerprint } = f.qr
  const key = await signer()
  const name = 'Android'
  const send = (step, body = {}) => f.post('auth/nearby', { step, serverId, fingerprint, ...body })
  for (const action of ['leaveNearby', 'cancel', 'phone', 'expiry', 'disable']) {
    f.advance(5000)
    await f.admin('watchNearby')
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
    const parts = [serverId, fingerprint, key.publicKey, name, nonce]
    const commitment = createHash('sha256')
      .update(JSON.stringify(['dsakiko/nearby/commit/v1', ...parts]))
      .digest('base64url')
    const { id, challenge } = (await send('begin', { name, publicKey: key.publicKey, commitment }))
      .value
    const signature = await key.sign(
      JSON.stringify(['dsakiko/nearby/proof/v1', ...parts, id, challenge])
    )
    const { deviceId } = (await send('confirm', { nonce, id, signature })).value
    if (action === 'phone') await send('cancel', { id })
    else if (action === 'expiry') f.advance(5000)
    else if (action === 'disable') await f.admin('configureNative', { discovery: false })
    else await f.admin(action, id)
    expect((await f.admin('list')).nearby).toBeNull()
    await expect(f.admin('approve', deviceId)).rejects.toThrow()
  }
})

test('原生事件按实例和连接尝试接管，票据晚到、会话续期及旧关闭均不能抢回订阅', async () => {
  const f = await fixture()
  const phone = await f.pair()
  let token = await phone.session.getToken()
  const issue = (instance, attempt) =>
    f.post('events-ticket', { event: { instance, attempt } }, token)
  const ticket = async (instance, attempt) => (await issue(instance, attempt)).value.url
  const open = async (url) => {
    const client = new WebSocket(url, { ca: f.ca })
    await once(client, 'open')
    return client
  }
  const subscribe = async (client) => {
    const event = once(client, 'message')
    client.send(JSON.stringify({ kind: 'subscribe', topic: 'notices', id: 'same' }))
    await event
  }
  const listeners = new Set()
  const disposed = vi.fn()
  f.backend.notices.observe = (listener) => {
    listeners.add(listener)
    listener({ notices: [] })
    return () => {
      listeners.delete(listener)
      disposed()
    }
  }
  const old = await open(await ticket(8, 1))
  await subscribe(old)
  const slow = await ticket(8, 2)
  const newer = await ticket(8, 3)
  // 签发未使用的票据不影响当前订阅。
  const ack = once(old, 'message')
  old.send(JSON.stringify({ kind: 'probe', id: 'p' }))
  expect(JSON.parse((await ack)[0]).kind).toBe('probe-ack')
  expect(disposed).not.toHaveBeenCalled()
  const oldClose = once(old, 'close')
  const next = await open(newer)
  expect((await oldClose)[0]).toBe(4009)
  expect(disposed).toHaveBeenCalledTimes(1)
  expect(listeners.size).toBe(0)
  await subscribe(next)
  await expect(open(slow)).rejects.toThrow('409')
  expect((await issue(8, 3)).problem.code).toBe('connection_replaced')
  expect((await issue(8, 2)).problem.code).toBe('connection_replaced')
  const late = await ticket(8, 99)
  token = await f.session(phone.deviceId, phone.key).getToken()
  const nextClose = once(next, 'close')
  const restarted = await open(await ticket(9, 1))
  expect((await nextClose)[0]).toBe(4009)
  await subscribe(restarted)
  expect(listeners.size).toBe(1)
  expect(disposed).toHaveBeenCalledTimes(2)
  const closed = once(restarted, 'close')
  restarted.close()
  await closed
  await vi.waitFor(() => expect(listeners.size).toBe(0))
  await expect(open(late)).rejects.toThrow('409')
  expect((await issue(8, 100)).problem.code).toBe('connection_replaced')
  expect(disposed).toHaveBeenCalledTimes(3)
})

test('接管时异步建立中的旧订阅完成后只释放一次，不能向新连接推送', async () => {
  const f = await fixture()
  const phone = await f.pair()
  const token = await phone.session.getToken()
  const open = async (attempt) => {
    const { value } = await f.post('events-ticket', { event: { instance: 1, attempt } }, token)
    const socket = new WebSocket(value.url, { ca: f.ca })
    await once(socket, 'open')
    return socket
  }
  let complete
  const dispose = vi.fn()
  f.backend.settings = {
    observe: (listener) =>
      new Promise((resolve) => {
        complete = () => {
          listener({})
          resolve(dispose)
        }
      })
  }
  const a = await open(1)
  a.send(JSON.stringify({ kind: 'subscribe', topic: 'settings', id: 'one' }))
  await vi.waitFor(() => expect(complete).toBeTypeOf('function'))
  const b = await open(2)
  const listener = vi.fn()
  b.on('message', listener)
  complete()
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
  expect(listener).not.toHaveBeenCalled()
  b.close()
})
