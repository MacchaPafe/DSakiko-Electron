import { selectProtocol } from '../../src/shared/contracts/device-protocol.js'
import { test, expect } from 'vitest'
import { deviceAddresses } from '../../src/server/device-addresses.js'
import {
  deviceLink,
  parseDeviceLink,
  sharedDeviceLink
} from '../../src/shared/contracts/device-auth.js'

const networks = {
  lo0: [{ address: '127.0.0.1', internal: true }],
  utun0: [{ address: '198.18.0.1' }, { address: '10.0.0.3' }, { address: '198.19.255.254' }],
  en0: [
    { address: '192.168.1.5' },
    { address: '172.16.1.1' },
    { address: '198.20.0.1' },
    { address: 'fd00::1' },
    { address: 'fe80::1' }
  ],
  docker0: [{ address: '192.168.1.5' }],
  eth0: [{ address: '169.254.1.1' }, { address: '0.0.0.0' }, { address: '224.0.0.1' }]
}
test('只开放本机时不推荐不可用地址，网卡重复时保留物理网卡', () => {
  const results = deviceAddresses(['127.0.0.1'], networks)
  expect(results[0].address).toBe('127.0.0.1')
  expect(results.slice(1).every((item) => !item.available)).toBe(true)
  expect(results.filter((item) => item.address === '192.168.1.5')).toEqual([
    expect.objectContaining({ name: 'en0' })
  ])
  expect(results.map((item) => item.address)).not.toContain('fe80::1')
  expect(deviceAddresses(['127.0.0.1'], {})).toHaveLength(1)
})
test('多入口按局域网、其他网卡、虚拟接口、链路本地和基准测试地址分级', () => {
  const all = deviceAddresses([], networks).map((item) => item.address)
  const results = deviceAddresses(all, networks)
  expect(results.map((item) => item.address)).toEqual([
    '172.16.1.1',
    '192.168.1.5',
    'fd00::1',
    '127.0.0.1',
    '198.20.0.1',
    '10.0.0.3',
    '169.254.1.1',
    '198.18.0.1',
    '198.19.255.254'
  ])
})
test('邀请链接支持地址和端口，保留签名要素，拒绝换协议、缺失字段或拼接路径', () => {
  const input = {
    endpoint: 'https://127.0.0.1:24443',
    serverId: crypto.randomUUID(),
    fingerprint: 'A'.repeat(43),
    invitation: 'B'.repeat(43),
    expiresAt: Date.now() + 120000
  }
  for (const endpoint of [input.endpoint, 'https://[fd00::1]:4433']) {
    const invite = {
      ...input,
      endpoint
    }
    const link = deviceLink(invite)
    expect(parseDeviceLink(link)).toEqual({ version: 2, kind: 'native', ...invite })
    expect(link.split('#')[0]).not.toContain(input.invitation)
    for (const value of [
      link.replace('https:', 'http:'),
      link.replace('/connect', '/wrong'),
      link.split('#')[0],
      link.replace('native2.', 'web2.')
    ])
      expect(() => parseDeviceLink(value)).toThrow()
  }
})

test('通配监听只将实际 IPv4 网卡和回环地址标为可用，不提供通配地址作为链接', () => {
  const items = deviceAddresses(['0.0.0.0'], networks)
  expect(items.some((item) => item.address === '0.0.0.0')).toBe(false)
  for (const item of items) expect(item.available).toBe(!item.address.includes(':'))
})

test('协议只选共同支持的最高版本，明确指出需要更新的一端', () => {
  const server = { minimum: 2, maximum: 4, capabilities: ['chat', 'live2d'] }
  const phone = { minimum: 1, maximum: 3, capabilities: ['chat', 'other'] }
  expect(selectProtocol(phone, server)).toEqual({
    minimum: 2,
    maximum: 4,
    version: 3,
    capabilities: ['chat']
  })
  expect(selectProtocol({ ...phone, maximum: 1 }, server).error).toBe('update_client')
  expect(selectProtocol({ ...phone, minimum: 5, maximum: 5 }, server).error).toBe('update_desktop')
})

test('同一地址属于多张网卡时，原生跟随不猜归属，网页仍展示优先地址', () => {
  const duplicate = '192.168.1.5'
  expect(deviceAddresses([], networks, true).some((item) => item.address === duplicate)).toBe(false)
  expect(deviceAddresses([], networks).find((item) => item.address === duplicate).name).toBe('en0')
})

test('共用码只允许同一个主机的两个入口，独立解析凭据与实际 TLS 端口', () => {
  const web = {
    endpoint: 'http://[fd00::7]:18420',
    serverId: crypto.randomUUID(),
    invitation: 'W'.repeat(43),
    expiresAt: Date.now() + 120000
  }
  const native = {
    ...web,
    endpoint: 'https://[fd00::7]:50001',
    invitation: 'N'.repeat(43),
    fingerprint: 'P'.repeat(43)
  }
  const link = sharedDeviceLink(web, native)
  expect(parseDeviceLink(link)).toEqual({ ...web, kind: 'web', version: 3 })
  expect(parseDeviceLink(link, 'native')).toEqual({ ...native, kind: 'native', version: 3 })
  expect(() => sharedDeviceLink(web, { ...native, endpoint: 'https://[fd00::8]:50001' })).toThrow()
  for (const bad of [
    link.replace('http:', 'https:'),
    link.replace('/connect', '/connect?url=other'),
    link.replace('.50001.', '.65536.'),
    link.replace('.50001.', '.18420.'),
    link.replace(native.invitation, web.invitation),
    link.slice(0, -1)
  ])
    expect(() => parseDeviceLink(bad, 'native')).toThrow()
})
