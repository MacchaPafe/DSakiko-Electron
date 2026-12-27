import { NearbyPairing } from './nearby-pairing.js'
import { computerName } from './device-discovery.js'
import { selectProtocol } from '../shared/contracts/device-protocol.js'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { join } from 'node:path'
import { readJson, writeJson, SerialQueue, requireValue, failure } from '../backend/core/support.js'
import {
  deviceLink,
  sharedDeviceLink,
  pairingMessage,
  authenticationMessage
} from '../shared/contracts/device-auth.js'

const channel = (endpoint) => (endpoint.startsWith('https://') ? 'native' : 'web')

function negotiate(protocol) {
  const selection = selectProtocol(protocol)
  if (selection.error === 'update_desktop')
    throw failure('update_desktop', '电脑端版本过旧，请更新电脑端后再连接。')
  if (selection.error === 'update_client')
    throw failure('update_client', '手机客户端版本过旧，请更新后再连接。')
  requireValue(!selection.error, 'invalid_protocol', '版本不兼容，请更新应用后重试。')
  return selection
}

const secret = () => randomBytes(32).toString('base64url')
const digest = (value) => createHash('sha256').update(value).digest('hex')
const deny = () => failure('unauthorized', '设备身份无效，请重新连接。')
export const sessionTTL = 15 * 60 * 1000

function checkDeviceName(name) {
  requireValue(
    typeof name === 'string' &&
      name.length <= 64 &&
      name.trim() === name &&
      name.length > 0 &&
      !/[\p{Cc}\p{Cf}]/u.test(name),
    'invalid_device_name'
  )
}

function verifyProof(publicKey, message, signature) {
  try {
    if (
      typeof publicKey !== 'string' ||
      publicKey.length > 160 ||
      typeof signature !== 'string' ||
      !/^[-_a-zA-Z0-9]{128}$/.test(signature)
    )
      return false
    const key = createPublicKey({
      key: Buffer.from(publicKey, 'base64url'),
      format: 'der',
      type: 'spki'
    })
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'secp384r1')
      return false
    if (key.export({ format: 'der', type: 'spki' }).toString('base64url') !== publicKey)
      return false
    return verify(
      'sha384',
      Buffer.from(message),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
  } catch {
    return false
  }
}

/** @typedef {{deviceId:string,name:string,publicKey:string,createdAt:number,kind:string}} Device 后端签发身份，名称仅供展示。 */
/** 设备表的小型事务串行提交。挑战和会话只在内存里存在，不依赖客户端上报的页面 ID。 */
export class DeviceAuthority {
  queue = new SerialQueue()
  challenges = new Map()
  sessions = new Map()
  invitations = new Map()
  nearby = new NearbyPairing()
  closed = false

  /** @param {string} root 私有目录。 @param {object} options 服务器公开身份、撤销回调和可注入时钟。 @returns {Promise<DeviceAuthority>} 设备注册表。 */
  static async open(root, { serverId, fingerprint, onRevoke, onDisconnect, now = Date.now }) {
    const authority = new DeviceAuthority()
    const path = join(root, 'devices.json')
    const saved = await readJson(path, { serverId, devices: [] })
    requireValue(
      saved?.serverId === serverId &&
        Array.isArray(saved.devices) &&
        saved.devices.every(
          (device) =>
            typeof device?.deviceId === 'string' &&
            [undefined, 'native', 'web'].includes(device.kind) &&
            device.deviceId.length > 0 &&
            typeof device.publicKey === 'string' &&
            typeof device.name === 'string' &&
            Number.isFinite(device.createdAt)
        ) &&
        new Set(saved.devices.map((device) => device.deviceId)).size === saved.devices.length,
      'invalid_identity'
    )
    Object.assign(authority, {
      serverId,
      fingerprint,
      path,
      devices: saved.devices.map((device) => ({ ...device, kind: device.kind ?? 'web' })),
      onRevoke,
      onDisconnect,
      now
    })
    return authority
  }

  sweep() {
    const now = this.now()
    this.nearby.sweep(now)
    for (const [kind, invite] of this.invitations)
      if (invite.expiresAt <= now) this.invitations.delete(kind)
    for (const map of [this.challenges, this.sessions]) {
      for (const [id, item] of map) if (item.expiresAt <= now) map.delete(id)
    }
  }
  cancelChannel(kind) {
    return this.queue.run('devices', () => this.cancel(this.invitations.get(kind)?.id))
  }
  cancel(id) {
    if (id && this.nearby.current?.id === id) this.nearby.current = null
    for (const [kind, code] of this.invitations) if (code.id === id) this.invitations.delete(kind)
  }
  // 两个入口共用一次审批机会。各自使用独立随机数，网页的签名不能在原生端重放。
  issue(endpoints, kind, shared) {
    requireValue(endpoints[kind], 'address_unavailable', '当前未在这个地址提供连接。')
    if (this.invitations.has(kind) || (shared && this.invitations.size)) return
    const id = randomUUID()
    const expiresAt = this.now() + 120000
    const create = (target) => ({
      ...target,
      id,
      expiresAt,
      shared,
      invitation: secret(),
      serverId: this.serverId,
      fingerprint: this.fingerprint
    })
    if (shared) {
      const web = create(endpoints.web)
      const native = create(endpoints.native)
      const link = sharedDeviceLink(web, native)
      this.invitations.set('web', { ...web, link })
      this.invitations.set('native', { ...native, link })
    } else {
      const code = create(endpoints[kind])
      this.invitations.set(kind, { ...code, link: deviceLink(code) })
    }
  }
  // 只经主窗口 IPC 调用。批准必须带上所见申请 ID，过期按钮不能批准后来者。
  manage(action, id, endpoints, kind = 'web') {
    return this.queue.run('devices', async () => {
      requireValue(!this.closed, 'backend_closed')
      this.sweep()
      const shared = Boolean(endpoints.web && endpoints.web.address === endpoints.native?.address)
      // 切换可用入口后废弃旧二维码，保留仍在监听的入口上已提交的申请。
      for (const [entry, code] of this.invitations)
        if (
          !code.pending &&
          (code.endpoint !== endpoints[entry]?.endpoint || code.shared !== shared)
        )
          this.cancel(code.id)
      if (!endpoints.native?.discoverable) this.nearby.watch(this.now(), false)
      if (action === 'watchNearby' || action === 'leaveNearby')
        this.nearby.watch(
          this.now(),
          action === 'watchNearby' && Boolean(endpoints.native?.discoverable)
        )
      else if (action === 'invite') this.issue(endpoints, kind, shared)
      else if (action === 'cancel') this.cancel(id)
      else if (action === 'approve') {
        const invite = [this.nearby.current, ...this.invitations.values()].find(
          (item) => item?.pending?.deviceId === id
        )
        requireValue(
          invite?.pending && invite.pending.deviceId === id,
          'pairing_expired',
          '申请已失效，请重新连接。'
        )
        requireValue(
          !this.devices.some((d) => d.publicKey === invite.pending.publicKey),
          'already_paired'
        )
        await this.save([...this.devices, { ...invite.pending, createdAt: this.now() }])
        if (invite === this.nearby.current) this.nearby.current = null
        else this.invitations.delete(channel(invite.endpoint))
      } else if (action === 'rename') {
        const { deviceId, name } = id ?? {}
        checkDeviceName(name)
        const device = this.devices.find((item) => item.deviceId === deviceId)
        requireValue(device, 'device_missing')
        if (device.name !== name)
          await this.save(this.devices.map((item) => (item === device ? { ...item, name } : item)))
      } else if (action === 'revoke') {
        const next = this.devices.filter((d) => d.deviceId !== id)
        requireValue(next.length !== this.devices.length, 'device_missing')
        await this.save(next)
        for (const map of [this.challenges, this.sessions]) {
          for (const [key, item] of map) if (item.deviceId === id) map.delete(key)
        }
        this.onRevoke?.(id)
      } else requireValue(action === 'list' || action === 'refresh')
      return {
        devices: this.devices.map(({ name, deviceId, createdAt, kind }) => ({
          name,
          deviceId,
          createdAt,
          kind
        })),
        nearby: this.nearby.describe(),
        invitation: this.describe('web'),
        nativeInvitation: this.describe('native')
      }
    })
  }
  describe(kind) {
    const current = this.invitations.get(kind)
    if (!current) return null
    return {
      id: current.id,
      address: current.address,
      expiresAt: current.expiresAt,
      shared: current.shared,
      pending: current.pending
        ? { name: current.pending.name, deviceId: current.pending.deviceId, kind }
        : null,
      link: current.pending ? null : current.link
    }
  }
  async save(devices) {
    await writeJson(this.path, { serverId: this.serverId, devices })
    this.devices = devices
  }
  request(input, endpoint) {
    const { invitation, name, publicKey, signature } = input
    const kind = channel(endpoint)
    const current = this.invitations.get(kind)
    requireValue(
      current && current.invitation === invitation && current.endpoint === endpoint,
      'pairing_expired',
      '链接已失效，请重新扫码或打开最新的访问链接。'
    )
    checkDeviceName(name)
    if (!verifyProof(publicKey, pairingMessage(input), signature)) throw deny()
    if (current.pending) {
      if (current.pending.publicKey !== publicKey || current.pending.name !== name) {
        this.invitations.delete(kind)
        throw failure('pairing_conflict', '有多台设备同时申请，请使用新链接逐台连接。')
      }
    } else {
      requireValue(!this.devices.some((d) => d.publicKey === publicKey), 'already_paired')
      // 在倒计时的最后一秒扫码，也要给用户完整的确认时间。重复申请不能续期。
      current.expiresAt = this.now() + 120000
      if (current.shared) this.invitations.delete(kind === 'web' ? 'native' : 'web')
      current.pending = { deviceId: randomUUID(), name, publicKey, kind }
    }
    return { deviceId: current.pending.deviceId, expiresAt: current.expiresAt }
  }
  /** 设备端口仅在这些小型认证请求中允许无令牌访问。 */
  exchange(action, input, endpoint, isOpen) {
    return this.queue.run('devices', () => {
      this.sweep()
      if (!isOpen() || this.closed || !input) throw deny()
      if (action === 'nearby') {
        if (channel(endpoint) !== 'native') throw deny()
        return this.nearby.exchange(input, endpoint, this, verifyProof, checkDeviceName)
      }
      if (input.serverId !== this.serverId) throw deny()
      if (action === 'pair') return this.request(input, endpoint)
      const { deviceId, challenge, signature } = input
      const kind = channel(endpoint)
      if (
        deviceId &&
        (deviceId === this.invitations.get(kind)?.pending?.deviceId ||
          (kind === 'native' && deviceId === this.nearby.current?.pending?.deviceId))
      )
        throw failure('pairing_pending', '请在电脑上允许连接。', true)
      const device = this.devices.find((d) => d.deviceId === deviceId)
      if (!device || device.kind !== kind) throw deny()
      if (action === 'challenge') {
        requireValue(this.challenges.size < 1024, 'challenge_capacity')
        const value = secret()
        this.challenges.set(value, { endpoint, deviceId, expiresAt: this.now() + 60000 })
        return { challenge: value }
      }
      const pending = this.challenges.get(challenge)
      if (
        action !== 'session' ||
        !pending ||
        pending.endpoint !== endpoint ||
        pending.deviceId !== deviceId
      )
        throw deny()
      this.challenges.delete(challenge)
      if (!verifyProof(device.publicKey, authenticationMessage(input), signature)) throw deny()
      // 签名验过且挑战已消费，协议不兼容时不签发任何业务令牌。
      const protocol = kind === 'native' ? negotiate(input.protocol) : undefined
      requireValue(this.sessions.size < 1024, 'session_capacity')
      const accessToken = secret()
      const expiresAt = this.now() + sessionTTL
      this.sessions.set(digest(accessToken), {
        endpoint,
        deviceId,
        expiresAt,
        isOpen,
        capabilities: protocol?.capabilities
      })
      return {
        accessToken,
        expiresAt,
        ttlMs: sessionTTL,
        protocol,
        computer: kind === 'native' ? computerName() : undefined
      }
    })
  }
  authorize(header, endpoint) {
    if (!header?.startsWith('Bearer ')) throw deny()
    const session = this.sessions.get(digest(header.slice(7)))
    if (!this.valid(session) || session.endpoint !== endpoint) throw deny()
    return session
  }
  paired(id) {
    return !this.closed && this.devices.some((device) => device.deviceId === id)
  }
  valid(session) {
    return session?.expiresAt > this.now() && session.isOpen() && this.paired(session.deviceId)
  }
  // 切换入口时只撤销运行时授权，保留长期身份。已受理的聊天任务继续执行。
  async disconnect(kind, endpoints) {
    await this.queue.run('devices', () => {
      const matches = (item) =>
        channel(item.endpoint) === kind && (!endpoints || endpoints.has(item.endpoint))
      if (this.nearby.current && matches(this.nearby.current)) this.nearby.current = null
      const code = this.invitations.get(kind)
      if (code && matches(code)) this.cancel(code.id)
      for (const map of [this.challenges, this.sessions])
        for (const [id, item] of map) if (matches(item)) map.delete(id)
      if (endpoints) this.onDisconnect?.(endpoints)
      else
        for (const device of this.devices)
          if (device.kind === kind) this.onRevoke?.(device.deviceId)
    })
  }
  async close() {
    this.closed = true
    this.nearby.watch(this.now(), false)
    this.invitations.clear()
    this.challenges.clear()
    this.sessions.clear()
    await this.queue.run('devices', () => {})
  }
}
