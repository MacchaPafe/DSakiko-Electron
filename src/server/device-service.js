import { setInterval, clearInterval } from 'node:timers'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readJson, writeJson, SerialQueue, requireValue } from '../backend/core/support.js'
import { canDiscover, deviceAddresses } from './device-addresses.js'
import { DeviceAuthority } from './device-authority.js'
import { loadDeviceIdentity } from './device-identity.js'
import { bindDevices, hostLiteral } from './device-listeners.js'
import { publishDevice } from './device-discovery.js'

const validPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535
const selectable = (item, single) => single || !item.address.includes(':')
const bindError = (e) => (e.code === 'EADDRINUSE' ? 'port_conflict' : 'bind_failed')

/** @typedef {{enabled:boolean,confirmed:boolean,single:boolean,address:string,webPort:number,native:{enabled:boolean,tlsPort:number,interfaces:string[],all:boolean,discovery:boolean}}} DeviceNetwork 网页固定地址，原生按网卡名跟随。空网卡名明确表示仅本机。 */
function defaults() {
  const first = deviceAddresses([])[0]
  return {
    enabled: false,
    confirmed: false,
    single: true,
    address: first.address,
    webPort: 18420,
    native: { enabled: false, tlsPort: 18421, interfaces: [], all: true, discovery: true }
  }
}

function validInterfaces(names) {
  return (
    Array.isArray(names) &&
    names.length > 0 &&
    new Set(names).size === names.length &&
    names.every((name) => typeof name === 'string' && (name || names.length === 1))
  )
}

// 每张网卡按地址优先级选一个可直连地址，已选择但断开的网卡留在列表中。
function adapters(names) {
  const entries = new Map()
  for (const item of deviceAddresses([], undefined, true)) {
    if (!entries.has(item.name)) entries.set(item.name, item)
  }
  for (const name of names)
    if (!entries.has(name)) entries.set(name, { name, address: null, label: '等待网络' })
  return [...entries.values()]
}

/**
 * 桌面专用管理入口。配置、网络变化与审批按序执行，业务请求不经过这把锁。
 * @param {object} options 本机目录、传输层回调和可替换的发现发布者。
 * @returns {Promise<object>} 管理接口不进入业务 API 白名单。
 */
export async function openDeviceService(options) {
  const { root, publish = publishDevice } = options
  const path = join(root, 'network.json')
  const queue = new SerialQueue()
  const upgraded = join(root, 'p384')
  const initial = defaults()
  let config = await readJson(path, initial)
  requireValue(
    config &&
      typeof config.single === 'boolean' &&
      typeof config.address === 'string' &&
      typeof config.enabled === 'boolean' &&
      typeof config.confirmed === 'boolean' &&
      (!config.enabled || config.confirmed) &&
      validPort(config.webPort),
    'invalid_network'
  )
  // 未配置的原生入口始终关闭，不能随网页开关一起开放。
  config = {
    enabled: config.enabled,
    confirmed: config.confirmed,
    address: config.address,
    single: config.single,
    webPort: config.webPort,
    native: config.native ? { all: false, discovery: true, ...config.native } : initial.native
  }
  requireValue(
    typeof config.native.enabled === 'boolean' &&
      validPort(config.native.tlsPort) &&
      typeof config.native.all === 'boolean' &&
      typeof config.native.discovery === 'boolean' &&
      (config.native.all
        ? Array.isArray(config.native.interfaces) && !config.native.interfaces.length
        : validInterfaces(config.native.interfaces)),
    'invalid_network'
  )
  let authority,
    identity,
    web,
    webError = null,
    closed = false,
    monitor
  let native = []
  async function initialize(dir) {
    identity = await loadDeviceIdentity(dir)
    if (!identity.legacy) authority = await DeviceAuthority.open(dir, { ...options, ...identity })
  }
  async function stopWeb() {
    if (!web) return
    const old = web
    web = null
    await Promise.all([old.close(), authority.disconnect('web')])
  }
  function addresses() {
    const listening = config.single ? [config.address, '127.0.0.1'] : ['0.0.0.0']
    return deviceAddresses(web ? listening : []).map((item) => ({
      ...item,
      selectable: selectable(item, config.single)
    }))
  }
  async function configureWeb(patch = {}, restore = false) {
    const next = { ...config }
    for (const key of ['enabled', 'single'])
      if (key in patch) {
        requireValue(typeof patch[key] === 'boolean', 'invalid_network')
        next[key] = patch[key]
      }
    if (patch.confirmed === true && next.enabled) next.confirmed = true
    requireValue(!next.enabled || next.confirmed, 'confirmation_required')
    const choices = addresses().filter((item) => selectable(item, next.single))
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
      web &&
      next.enabled &&
      next.single === config.single &&
      (!next.single || next.address === config.address) &&
      !patch.alternative &&
      !missing
    if (!reuse) await stopWeb()
    else if (next.address !== config.address) {
      await authority.cancelChannel('web')
    }
    let pending
    webError = null
    if (next.enabled && !reuse) {
      if (missing) webError = 'address_unavailable'
      else {
        try {
          const hosts = next.single ? [...new Set(['127.0.0.1', next.address])] : ['0.0.0.0']
          pending = await bindDevices({
            ...options,
            hosts,
            port: patch.alternative ? 0 : next.webPort,
            tls: false
          })
          next.webPort = pending.port
        } catch (error) {
          webError = bindError(error)
        }
      }
    }
    try {
      if (!restore || next.address !== config.address) await writeJson(path, next)
      config = next
      if (pending) {
        web = pending
        web.activate()
      }
    } catch (error) {
      await pending?.close()
      throw error
    }
  }

  async function closeBindings(items) {
    await Promise.all(
      items.flatMap((item) => [item.listener?.close(), item.discovery?.close().catch(() => {})])
    )
  }
  async function stopNative() {
    const previous = native
    native = []
    if (previous.length)
      await Promise.all([closeBindings(previous), authority.disconnect('native')])
  }
  async function configureNative(patch = {}, restore = false) {
    const next = { ...config.native }
    for (const key of ['enabled', 'discovery']) {
      if (!(key in patch)) continue
      requireValue(typeof patch[key] === 'boolean', 'invalid_network')
      next[key] = patch[key]
    }
    const choices = adapters(next.interfaces)
    if (patch.all === true) {
      next.all = true
      next.interfaces = []
    } else if ('interfaces' in patch) {
      requireValue(
        validInterfaces(patch.interfaces) &&
          patch.interfaces.every((name) => choices.some((item) => item.name === name)),
        'address_unavailable'
      )
      next.all = false
      next.interfaces = [...patch.interfaces]
    }
    let targets = []
    if (next.enabled)
      targets = next.all
        ? choices.filter((item) => item.name && item.address)
        : next.interfaces.map((name) => choices.find((item) => item.name === name))

    // 保留未变的监听与会话。仅在主动重试时重建失败项，避免轮询反复绑定冲突端口。
    const retry = !restore && Object.keys(patch).length === 0
    const retained = native.filter(
      (item) =>
        !patch.alternative &&
        !(retry && item.error) &&
        targets.some((target) => target.name === item.name && target.address === item.address)
    )
    const removed = native.filter((item) => !retained.includes(item))
    if (removed.length) {
      const endpoints = new Set(
        removed
          .filter((item) => item.listener)
          .map((item) => 'https://' + hostLiteral(item.address) + ':' + next.tlsPort)
      )
      native = retained
      const cleanup = retained.some((item) => item.listener) ? endpoints : undefined
      await Promise.all([closeBindings(removed), authority.disconnect('native', cleanup)])
    }
    const pending = []
    let port = patch.alternative ? 0 : next.tlsPort
    for (const { name, address } of targets) {
      const existing = retained.find((item) => item.name === name)
      if (existing) {
        pending.push(existing)
        continue
      }
      const item = { name, address, error: null }
      pending.push(item)
      if (!address) {
        item.error = 'address_unavailable'
        continue
      }
      try {
        item.listener = await bindDevices({
          ...options,
          identity,
          hosts: [address],
          port,
          tls: true
        })
        port = item.listener.port
        next.tlsPort = port
      } catch (e) {
        item.error = bindError(e)
      }
    }
    try {
      if (!restore) await writeJson(path, { ...config, native: next })
    } catch (error) {
      await closeBindings(pending.filter((item) => !retained.includes(item)))
      throw error
    }
    config.native = next
    native = pending
    for (const item of native) {
      if (!item.listener) continue
      if (!retained.includes(item)) item.listener.activate()
      const announce = next.discovery && canDiscover(item)
      if (item.discovery && (!announce || (retry && item.discovery.status === 'failed'))) {
        await item.discovery.close().catch(() => {})
        item.discovery = null
      }
      if (announce && !item.discovery)
        item.discovery = publish({ name: item.name, address: item.address, port })
    }
    if (next.enabled && !monitor) {
      // 即使设置页关闭也跟随 DHCP 和睡眠唤醒。排队后重新取配置，避免旧快照重新开启入口。
      monitor = setInterval(() => {
        void queue
          .run('network', async () => {
            if (!closed && config.native.enabled) await configureNative({}, true)
          })
          .catch(options.onDeviceError ?? (() => {}))
      }, 3000)
      monitor.unref()
    } else if (!next.enabled) {
      clearInterval(monitor)
      monitor = null
    }
  }

  const upgradedKey = join(upgraded, 'identity.json')
  requireValue(
    !existsSync(join(upgraded, 'devices.json')) || existsSync(upgradedKey),
    'invalid_identity'
  )
  await initialize(existsSync(upgradedKey) ? upgraded : root)
  if (authority && config.enabled) await configureWeb({}, true)
  if (authority && config.native.enabled) await configureNative({}, true)

  async function view(action, id) {
    const items = addresses()
    const { native: settings, ...network } = config
    const address = config.address
    const webOrigin =
      web && items.some((item) => item.available && item.address === address)
        ? 'http://' + hostLiteral(address) + ':' + config.webPort
        : null
    const common = webOrigin && native.find((item) => item.listener && item.address === address)
    const selected = common || native.find((item) => item.listener)
    const endpoint = selected
      ? 'https://' + hostLiteral(selected.address) + ':' + settings.tlsPort
      : null
    const phone = action === 'inviteNative'
    const target = phone ? selected?.address : address
    if (phone || action === 'invite') requireValue(!id || id === target, 'address_unavailable')
    const operation = ['configure', 'configureNative', 'upgrade'].includes(action) ? 'list' : action
    const { nativeInvitation, ...state } = await authority.manage(
      phone ? 'invite' : operation,
      id,
      {
        web: webOrigin && { address, endpoint: webOrigin },
        native: endpoint && {
          address: selected.address,
          endpoint,
          discoverable: settings.discovery
        }
      },
      phone ? 'native' : 'web'
    )
    return {
      ...state,
      addresses: items,
      network: { ...network, running: Boolean(web), error: webError, webOrigin },
      native: {
        invitation: nativeInvitation,
        network: {
          ...settings,
          running: Boolean(selected),
          address: selected?.address ?? null,
          endpoint
        },
        addresses: adapters(settings.interfaces).map((item) => {
          const binding = native.find((entry) => entry.name === item.name)
          return {
            ...item,
            available: Boolean(binding?.listener && binding.address === item.address),
            selectable: Boolean(item.address),
            discovery: binding?.discovery?.status ?? null,
            error: binding?.error ?? null
          }
        })
      }
    }
  }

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
      if (action === 'configure') await configureWeb(id)
      if (action === 'configureNative') await configureNative(id)
      if (
        action === 'refresh' &&
        config.enabled &&
        !addresses().some((item) => item.address === config.address)
      )
        await configureWeb({}, true)
      if (config.native.enabled && ['list', 'refresh', 'invite', 'inviteNative'].includes(action))
        await configureNative({}, true)
      return view(action, id)
    })
  }
  return {
    manage,
    // 菜单只读当前监听结果，不走 list，避免后台触发网卡重绑、配对邀请或续期。
    status() {
      if (!authority) return null
      let phone = 'off'
      if (config.native.enabled) {
        phone = 'waiting'
        if (native.some((item) => item.listener)) phone = 'running'
        else if (native.some((item) => item.error && item.error !== 'address_unavailable'))
          phone = 'failed'
      }
      let webUI = 'off'
      if (config.enabled) webUI = web ? 'running' : 'failed'
      return { phone, webUI }
    },
    get authority() {
      return authority
    },
    close() {
      closed = true
      return queue.run('network', async () => {
        clearInterval(monitor)
        await Promise.all([stopWeb(), stopNative()])
        await authority?.close()
      })
    }
  }
}
