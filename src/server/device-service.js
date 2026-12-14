import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readJson, writeJson, SerialQueue, requireValue } from '../backend/core/support.js'
import { deviceAddresses } from './device-addresses.js'
import { DeviceAuthority } from './device-authority.js'
import { loadDeviceIdentity } from './device-identity.js'
import { bindDevices, hostLiteral } from './device-listeners.js'

const validPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535
const selectable = (item, single) => single || !item.address.includes(':')
/** @typedef {{enabled:boolean,confirmed:boolean,single:boolean,address:string,webPort:number,tlsPort:number}} DeviceNetwork 仅持久化用户选择，启动结果每次由监听器确定。 */
/** @returns {DeviceNetwork} 首次开启前只选择推荐地址。 */
const defaults = () => ({
  enabled: false,
  confirmed: false,
  single: true,
  address: deviceAddresses([])[0].address,
  webPort: 18420,
  tlsPort: 18421
})

/**
 * 桌面专用管理入口。只串行化配置和审批，客户端业务请求不经过这把锁。
 * @param {object} options 本机数据目录、静态目录和传输层回调。
 * @returns {Promise<object>} 管理接口不进入业务 API 白名单。
 */
export async function openDeviceService(options) {
  const { root } = options
  const path = join(root, 'network.json')
  const queue = new SerialQueue()
  const upgraded = join(root, 'p384')
  let config = await readJson(path, defaults())
  requireValue(
    config &&
      typeof config.single === 'boolean' &&
      typeof config.address === 'string' &&
      typeof config.enabled === 'boolean' &&
      typeof config.confirmed === 'boolean' &&
      (!config.enabled || config.confirmed) &&
      validPort(config.webPort) &&
      validPort(config.tlsPort) &&
      config.tlsPort !== config.webPort,
    'invalid_network'
  )
  let authority,
    identity,
    group,
    error,
    closed = false
  async function initialize(dir) {
    identity = await loadDeviceIdentity(dir)
    if (!identity.legacy) authority = await DeviceAuthority.open(dir, { ...options, ...identity })
  }
  async function stop() {
    if (!group) return
    const old = group
    group = null
    await Promise.all([old.close(), authority.disconnect()])
  }
  function addresses(single = config.single) {
    let listening = []
    if (group) listening = config.single ? [config.address, '127.0.0.1'] : ['0.0.0.0']
    return deviceAddresses(listening).map((item) => ({
      ...item,
      selectable: selectable(item, single)
    }))
  }
  async function configure(patch = {}, restore = false) {
    const next = { ...config }
    for (const key of ['enabled', 'single'])
      if (key in patch) {
        requireValue(typeof patch[key] === 'boolean', 'invalid_network')
        next[key] = patch[key]
      }
    if (patch.confirmed === true && next.enabled) next.confirmed = true
    requireValue(!next.enabled || next.confirmed, 'confirmation_required')
    const choices = addresses(next.single).filter((item) => item.selectable)
    if ('address' in patch) {
      requireValue(
        choices.some((item) => item.address === patch.address),
        'address_unavailable'
      )
      next.address = patch.address
    } else if (!next.single && !choices.some((item) => item.address === next.address))
      next.address = choices[0].address
    const missing = !choices.some((item) => item.address === next.address)
    const reuse =
      group &&
      next.enabled &&
      next.single === config.single &&
      (!next.single || next.address === config.address) &&
      !patch.alternative &&
      !missing
    if (!reuse) await stop()
    else if (next.address !== config.address && authority.invitation)
      await authority.manage('cancel', authority.invitation.id)
    let pending
    error = null
    if (next.enabled && !reuse) {
      if (missing) error = 'address_unavailable'
      else {
        try {
          pending = await bindDevices({
            ...options,
            identity,
            config: patch.alternative ? { ...next, webPort: 0, tlsPort: 0 } : next
          })
          next.webPort = pending.webPort
          next.tlsPort = pending.tlsPort
        } catch (e) {
          error = e.code === 'EADDRINUSE' ? 'port_conflict' : 'bind_failed'
        }
      }
    }
    try {
      if (!restore || next.address !== config.address) await writeJson(path, next)
      config = next
      if (pending) {
        group = pending
        group.activate()
      }
    } catch (e) {
      await pending?.close()
      throw e
    }
  }
  const upgradedKey = join(upgraded, 'identity.json')
  requireValue(
    !existsSync(join(upgraded, 'devices.json')) || existsSync(upgradedKey),
    'invalid_identity'
  )
  await initialize(existsSync(upgradedKey) ? upgraded : root)
  if (authority && config.enabled) await configure({}, true)
  function manage(action, id) {
    return queue.run('network', async () => {
      requireValue(!closed, 'backend_closed')
      if (!authority) {
        if (action === 'upgrade') {
          await initialize(upgraded)
          requireValue(authority, 'invalid_identity')
        } else {
          requireValue(['list', 'refresh'].includes(action), 'upgrade_required')
          return { legacy: true, devices: [], addresses: [], invitation: null }
        }
      }
      if (action === 'configure') await configure(id)
      if (
        action === 'refresh' &&
        config.enabled &&
        !addresses().some((i) => i.address === config.address)
      )
        await configure({}, true)
      const items = addresses()
      const address = config.address
      const endpoints = group &&
        items.some((i) => i.available && i.address === address) && {
          address,
          webOrigin: 'http://' + hostLiteral(address) + ':' + config.webPort,
          endpoint: 'https://' + hostLiteral(address) + ':' + config.tlsPort
        }
      if (action === 'invite') requireValue(!id || id === address, 'address_unavailable')
      const state = await authority.manage(
        ['configure', 'upgrade'].includes(action) ? 'list' : action,
        id,
        endpoints
      )
      return {
        ...state,
        addresses: items,
        network: {
          ...config,
          running: Boolean(group),
          error,
          webOrigin: endpoints?.webOrigin ?? null
        }
      }
    })
  }
  return {
    manage,
    get authority() {
      return authority
    },
    close() {
      closed = true
      return queue.run('network', async () => {
        await stop()
        await authority?.close()
      })
    }
  }
}
