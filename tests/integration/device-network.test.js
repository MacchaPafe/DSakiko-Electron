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
      [18421, '127.0.0.1'],
      [18420, addresses[0]],
      [18421, addresses[0]]
    ])
    await manage('invite')
    const switched = await manage('configure', { address: addresses[1] })
    expect(switched.invitation).toBeNull()
    expect(binds.slice(-2)).toEqual([
      [18420, addresses[1]],
      [18421, addresses[1]]
    ])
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
    expect(binds.slice(-2)).toEqual([
      [18420, '0.0.0.0'],
      [18421, '0.0.0.0']
    ])
    const total = binds.length
    await manage('invite')
    expect((await manage('configure', { address: addresses[0] })).invitation).toBeNull()
    const link = parseDeviceLink((await manage('invite')).invitation.link)
    expect(link.webOrigin).toBe('http://192.168.2.2:18420')
    expect(link.endpoint).toBe('https://192.168.2.2:18421')
    expect(binds.length).toBe(total)
  } finally {
    listen.mockRestore()
    await service?.close()
    await rm(root, { recursive: true, force: true })
  }
})
