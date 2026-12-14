import { test, expect } from 'vitest'
import { deviceAddresses } from '../../src/server/device-addresses.js'
import { deviceLink, parseDeviceLink } from '../../src/shared/contracts/device-auth.js'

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
      endpoint,
      webOrigin: 'http://' + new URL(endpoint).hostname + ':18420'
    }
    const link = deviceLink(invite)
    expect(parseDeviceLink(link)).toEqual({ version: 2, ...invite })
    expect(link.split('#')[0]).not.toContain(input.invitation)
    for (const value of [
      link.replace('http:', 'https:'),
      link.replace('/connect', '/wrong'),
      link.split('#')[0],
      link.replace('v2.', 'v1.')
    ])
      expect(() => parseDeviceLink(value)).toThrow()
  }
})

test('通配监听只将实际 IPv4 网卡和回环地址标为可用，不提供通配地址作为链接', () => {
  const items = deviceAddresses(['0.0.0.0'], networks)
  expect(items.some((item) => item.address === '0.0.0.0')).toBe(false)
  for (const item of items) expect(item.available).toBe(!item.address.includes(':'))
})
