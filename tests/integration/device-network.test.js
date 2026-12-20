import { expect, test, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir, networkInterfaces } from 'node:os'
import { Server } from 'node:net'
import { openDeviceService } from '../../src/server/device-service.js'
import { parseDeviceLink } from '../../src/shared/contracts/device-auth.js'

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal()),
  networkInterfaces: vi.fn()
}))

test('单地址更换会重绑并取消邀请。所有网卡模式只切换展示，始终用真实地址生成链接', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-network-'))
  const addresses = ['192.168.2.2', '10.0.0.7']
  const networks = {
    en0: addresses.map((address) => ({ address })),
    en1: [{ address: 'fd00::1234' }]
  }
  networkInterfaces.mockReturnValue(networks)
  // 拦截实际套接字绑定，测试绝不向局域网开放端口。
  const binds = []
  const listen = vi
    .spyOn(Server.prototype, 'listen')
    .mockImplementation(function (port, host, ready) {
      binds.push([port, host])
      this.address = () => ({ port })
      ready()
      return this
    })
  let service
  try {
    service = await openDeviceService({ root })
    const { manage } = service
    const start = await manage('configure', {
      enabled: true,
      confirmed: true,
      address: addresses[0]
    })
    expect(start.network.running).toBe(true)
    expect(binds).toEqual([
      [18420, '127.0.0.1'],
      [18420, addresses[0]]
    ])
    await manage('invite')
    const switched = await manage('configure', { address: addresses[1] })
    expect(switched.invitation).toBeNull()
    expect(binds.slice(-1)).toEqual([[18420, addresses[1]]])
    networkInterfaces.mockReturnValue({ en0: [{ address: addresses[0] }] })
    const missing = await manage('refresh')
    expect(missing.network).toMatchObject({
      running: false,
      error: 'address_unavailable',
      address: addresses[1]
    })
    networkInterfaces.mockReturnValue(networks)
    const wildcard = await manage('configure', { single: false })
    expect(wildcard.addresses.find((item) => item.address === 'fd00::1234').selectable).toBe(false)
    expect(binds.slice(-1)).toEqual([[18420, '0.0.0.0']])
    const total = binds.length
    await manage('invite')
    expect((await manage('configure', { address: addresses[0] })).invitation).toBeNull()
    const link = parseDeviceLink((await manage('invite')).invitation.link)
    expect(link.endpoint).toBe('http://192.168.2.2:18420')
    expect(link.kind).toBe('web')
    expect(binds.length).toBe(total)
  } finally {
    listen.mockRestore()
    await service?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('手机只跟随所选网卡，换址自动重发广播，断网撤下，重启沿用选择', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-discovery-'))
  const network = (address) =>
    networkInterfaces.mockReturnValue({
      ...(address && { en1: [{ address }] }),
      en0: [{ address: '192.168.20.1' }]
    })
  network('192.168.10.2')
  const listen = vi
    .spyOn(Server.prototype, 'listen')
    .mockImplementation(function (port, host, ready) {
      this.address = () => ({ port: port || 49001 })
      ready()
      return this
    })
  const stop = vi.fn(async () => {})
  const publish = vi.fn(() => ({ status: 'published', close: stop }))
  let service
  try {
    service = await openDeviceService({ root, publish })
    const { manage } = service
    await manage('configureNative', { interfaces: ['en1'], enabled: true, alternative: true })
    expect(publish).toHaveBeenCalledWith({ name: 'en1', address: '192.168.10.2', port: 49001 })
    const first = parseDeviceLink((await manage('inviteNative')).native.invitation.link)
    expect(first.endpoint).toBe('https://192.168.10.2:49001')
    network('10.20.1.5')
    const changed = await manage('refresh')
    expect(changed.native.invitation).toBeNull()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenLastCalledWith({ name: 'en1', address: '10.20.1.5', port: 49001 })
    const second = parseDeviceLink((await manage('inviteNative')).native.invitation.link)
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(second.invitation).not.toBe(first.invitation)
    network(null)
    const offline = await manage('refresh')
    expect(offline.native.network).toMatchObject({ running: false, enabled: true, endpoint: null })
    expect(stop).toHaveBeenCalledTimes(2)
    await expect(manage('inviteNative')).rejects.toMatchObject({
      problem: { code: 'address_unavailable' }
    })
    network('192.168.6.6')
    expect((await manage('refresh')).native.network.running).toBe(true)
    await service.close()
    service = await openDeviceService({ root, publish })
    expect((await service.manage('list')).native.network.interfaces).toEqual(['en1'])
    expect(listen.mock.calls.map((call) => call[1])).toEqual([
      '192.168.10.2',
      '10.20.1.5',
      '192.168.6.6',
      '192.168.6.6'
    ])
    publish.mockReturnValue({ status: 'failed', close: stop })
    const both = await service.manage('configureNative', { interfaces: ['en0', 'en1'] })
    expect(
      both.native.addresses.filter((item) => item.available).map((item) => item.discovery)
    ).toEqual(['failed', 'published'])
    expect((await service.manage('inviteNative')).native.invitation.link).toBeTruthy()
    await service.manage('configureNative', { enabled: false })
    expect(stop).toHaveBeenCalledTimes(5)
  } finally {
    listen.mockRestore()
    await service?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('默认跟随全部网卡，虚拟网卡只直连。增减网卡或关闭发现保留现有监听', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsakiko-auto-'))
  const wifi = { en0: [{ address: '192.168.2.1' }] }
  const vpn = { utun2: [{ address: '10.10.1.3' }] }
  networkInterfaces.mockReturnValue(wifi)
  const listen = vi
    .spyOn(Server.prototype, 'listen')
    .mockImplementation(function (port, host, ready) {
      this.address = () => ({ port })
      ready()
      return this
    })
  const stop = vi.fn(async () => {})
  const publish = vi.fn(() => ({ status: 'published', close: stop }))
  let service
  try {
    service = await openDeviceService({ root, publish })
    const { manage } = service
    expect((await manage('list')).native.network).toMatchObject({
      enabled: false,
      all: true,
      discovery: true
    })
    await manage('configureNative', { enabled: true })
    const code = (await manage('inviteNative')).native.invitation
    networkInterfaces.mockReturnValue({ ...wifi, ...vpn })
    const added = await manage('refresh')
    expect(added.native.invitation).toEqual(code)
    expect(added.native.addresses.filter((item) => item.available)).toHaveLength(2)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
    await manage('configureNative', { discovery: false })
    expect(stop).toHaveBeenCalledTimes(1)
    networkInterfaces.mockReturnValue(wifi)
    expect((await manage('refresh')).native.invitation).toEqual(code)
    expect(listen.mock.calls.map((call) => call[1])).toEqual(['192.168.2.1', '10.10.1.3'])
    networkInterfaces.mockReturnValue({})
    expect((await manage('refresh')).native.network.running).toBe(false)
    networkInterfaces.mockReturnValue({ en1: [{ address: '192.168.2.9' }] })
    expect((await manage('refresh')).native.network.endpoint).toBe('https://192.168.2.9:18421')
    expect(publish).toHaveBeenCalledTimes(1)
    await manage('configure', { enabled: true, confirmed: true, address: '127.0.0.1' })
    await manage('inviteNative')
    const separate = await manage('invite')
    expect(separate.native.invitation.link).not.toEqual(separate.invitation.link)
    expect(separate.invitation.shared).toBe(false)
    await manage('configure', { address: '192.168.2.9' })
    const common = await manage('invite')
    expect(common.invitation.shared).toBe(true)
    expect(common.native.invitation.link).toBe(common.invitation.link)
    await manage('cancel', common.invitation.id)
    const cancelled = await manage('list')
    expect(cancelled.native.invitation).toBeNull()
    expect(cancelled.invitation).toBeNull()
    await service.close()
    service = await openDeviceService({ root, publish })
    expect((await service.manage('list')).native.network).toMatchObject({
      all: true,
      discovery: false
    })
  } finally {
    listen.mockRestore()
    await service?.close()
    await rm(root, { recursive: true, force: true })
  }
})
