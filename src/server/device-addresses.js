import { networkInterfaces } from 'node:os'
import ipaddr from 'ipaddr.js'

// 名称只用于同类地址的排序，不能据此判断是否可以对外监听。
const virtualNetwork =
  /^(?:utun|tun|tap|wg|veth|docker|virbr|vmnet|vboxnet|br-|tailscale|zt\w{5}|vethernet)|clash|mihomo|wintun|wireguard|virtualbox|vmware/i

/** @param {{name:string,address:string}} item 实际监听地址。 @returns {boolean} 仅在常规局域网发布电脑名，其他接口仍可直连。 */
export function canDiscover({ name, address }) {
  if (!name || !address || virtualNetwork.test(name)) return false
  return ['private', 'uniqueLocal'].includes(ipaddr.parse(address).range())
}

function classify(ip, name) {
  const range = ip.range()
  if (['loopback', 'unspecified', 'multicast', 'broadcast', 'ipv4Mapped'].includes(range))
    return null
  if (range === 'linkLocal' && ip.kind() === 'ipv6') return null
  if (ip.kind() === 'ipv4' && ip.match(ipaddr.IPv4.parse('198.18.0.0'), 15))
    return { label: '保留网段', score: 0 }
  if (range === 'reserved') return { label: '保留地址', score: 5 }
  if (range === 'linkLocal') return { label: '链路本地', score: 10 }
  if (virtualNetwork.test(name)) return { label: '虚拟网卡', score: 20 }
  if (range === 'private') return { label: '局域网', score: 100 }
  if (range === 'uniqueLocal') return { label: '局域网 IPv6', score: 90 }
  if (range === 'carrierGradeNat') return { label: '共享地址', score: 30 }
  return { label: ip.kind() === 'ipv4' ? '其他 IPv4' : '其他 IPv6', score: 40 }
}

/**
 * 枚举本机地址，优先显示实际可用的入口。同一地址出现多次时保留评分更高的网卡。
 * @param {string[]} listening 服务实际绑定的地址，不能由渲染进程声明。
 * @param {ReturnType<typeof networkInterfaces>} [networks] 当前系统网卡快照。
 * @param {boolean} [uniqueInterface] 按网卡发布时排除分属多张网卡的相同地址。
 * @returns {Array<{address:string,name:string,label:string,available:boolean}>} 按可用性、网络类型和名称排序。
 */
export function deviceAddresses(listening, networks, uniqueInterface = false) {
  if (!networks) {
    try {
      networks = networkInterfaces()
    } catch {
      networks = {}
    }
  }
  const ambiguous = new Set()
  const addresses = new Map()
  addresses.set('127.0.0.1', { address: '127.0.0.1', name: '', label: '仅本机', score: 60 })
  for (const [name, entries] of Object.entries(networks)) {
    for (const { address, internal } of entries ?? []) {
      if (internal || !ipaddr.isValid(address)) continue
      const ip = ipaddr.parse(address)
      const kind = classify(ip, name)
      if (!kind) continue
      const id = ip.toString()
      const previous = addresses.get(id)
      if (previous && previous.name !== name) ambiguous.add(id)
      if (previous && previous.score >= kind.score) continue
      addresses.set(id, { address: id, name, ...kind })
    }
  }
  if (uniqueInterface) for (const id of ambiguous) addresses.delete(id)
  return [...addresses.values()]
    .map((item) => ({
      ...item,
      available:
        listening.includes(item.address) ||
        (listening.includes('0.0.0.0') && !item.address.includes(':'))
    }))
    .sort(
      (a, b) =>
        Number(b.available) - Number(a.available) ||
        b.score - a.score ||
        a.name.localeCompare(b.name, 'en', { numeric: true }) ||
        a.address.localeCompare(b.address, 'en', { numeric: true })
    )
    .map(({ address, name, label, available }) => ({ address, name, label, available }))
}
