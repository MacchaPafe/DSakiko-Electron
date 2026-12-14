import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { join } from 'node:path'
import { readJson, writeJson, SerialQueue, requireValue, failure } from '../backend/core/support.js'
import {
  deviceLink,
  pairingMessage,
  authenticationMessage
} from '../shared/contracts/device-auth.js'

const secret = () => randomBytes(32).toString('base64url')
const digest = (value) => createHash('sha256').update(value).digest('hex')
const deny = () => failure('unauthorized', '设备身份无效，请重新连接。')
const sessionTTL = 15 * 60 * 1000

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

/** @typedef {{deviceId:string,name:string,publicKey:string,createdAt:number}} Device 后端签发身份，名称仅供展示。 */
/** 设备表的小型事务串行提交。挑战和会话只在内存里存在，不依赖客户端上报的页面 ID。 */
export class DeviceAuthority {
  queue = new SerialQueue()
  challenges = new Map()
  sessions = new Map()
  invitation = null
  closed = false

  /** @param {string} root 私有目录。 @param {object} options 服务器公开身份、撤销回调和可注入时钟。 @returns {Promise<DeviceAuthority>} 设备注册表。 */
  static async open(root, { serverId, fingerprint, onRevoke, now = Date.now }) {
    const authority = new DeviceAuthority()
    const path = join(root, 'devices.json')
    const saved = await readJson(path, { serverId, devices: [] })
    requireValue(
      saved?.serverId === serverId &&
        Array.isArray(saved.devices) &&
        saved.devices.every(
          (device) =>
            typeof device?.deviceId === 'string' &&
            device.deviceId.length > 0 &&
            typeof device.publicKey === 'string' &&
            typeof device.name === 'string' &&
            Number.isFinite(device.createdAt)
        ) &&
        new Set(saved.devices.map((device) => device.deviceId)).size === saved.devices.length,
      'invalid_identity'
    )
    Object.assign(authority, { serverId, fingerprint, path, devices: saved.devices, onRevoke, now })
    return authority
  }

  sweep() {
    const now = this.now()
    if (this.invitation?.expiresAt <= now) this.invitation = null
    for (const map of [this.challenges, this.sessions]) {
      for (const [id, item] of map) if (item.expiresAt <= now) map.delete(id)
    }
  }
  // 只经主窗口 IPC 调用。批准必须带上所见申请 ID，过期按钮不能批准后来者。
  manage(action, id, endpoints) {
    return this.queue.run('devices', async () => {
      requireValue(!this.closed, 'backend_closed')
      this.sweep()
      const invite = this.invitation
      if (action === 'invite') {
        requireValue(endpoints, 'address_unavailable', '当前未在这个地址提供连接。')
        // 多次进入设置或刷新倒计时都复用当前码，不能覆盖刚到达的设备申请。
        this.invitation ??= {
          ...endpoints,
          id: randomUUID(),
          secret: secret(),
          expiresAt: this.now() + 120000
        }
      } else if (action === 'cancel') {
        if (invite?.id === id) this.invitation = null
      } else if (action === 'approve') {
        requireValue(
          invite?.pending && invite.pending.deviceId === id,
          'pairing_expired',
          '申请已失效，请重新扫码或打开最新的访问链接。'
        )
        this.invitation = null
        await this.save([...this.devices, { ...invite.pending, createdAt: this.now() }])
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
        this.onRevoke(id)
      } else requireValue(action === 'list' || action === 'refresh')
      const current = this.invitation
      return {
        devices: this.devices.map(({ name, deviceId, createdAt }) => ({
          name,
          deviceId,
          createdAt
        })),
        invitation: current && {
          id: current.id,
          address: current.address,
          expiresAt: current.expiresAt,
          pending: current.pending
            ? { name: current.pending.name, deviceId: current.pending.deviceId }
            : null,
          link: current.pending
            ? null
            : deviceLink({
                serverId: this.serverId,
                endpoint: current.endpoint,
                webOrigin: current.webOrigin,
                fingerprint: this.fingerprint,
                invitation: current.secret,
                expiresAt: current.expiresAt
              })
        }
      }
    })
  }
  async save(devices) {
    await writeJson(this.path, { serverId: this.serverId, devices })
    this.devices = devices
  }
  request(input, endpoint) {
    const { invitation, name, publicKey, signature } = input
    const current = this.invitation
    requireValue(
      current &&
        current.secret === invitation &&
        [current.webOrigin, current.endpoint].includes(endpoint),
      'pairing_expired',
      '链接已失效，请重新扫码或打开最新的访问链接。'
    )
    checkDeviceName(name)
    if (!verifyProof(publicKey, pairingMessage(input), signature)) throw deny()
    if (current.pending) {
      if (current.pending.publicKey !== publicKey || current.pending.name !== name) {
        this.invitation = null
        throw failure('pairing_conflict', '有多台设备同时申请，请使用新链接逐台连接。')
      }
    } else {
      requireValue(!this.devices.some((d) => d.publicKey === publicKey), 'already_paired')
      // 在倒计时的最后一秒扫码，也要给用户完整的确认时间。重复申请不能续期。
      current.expiresAt = this.now() + 120000
      current.pending = { deviceId: randomUUID(), name, publicKey }
    }
    return { deviceId: current.pending.deviceId, expiresAt: current.expiresAt }
  }
  /** 仅有这三个小请求允许在没有访问令牌时进入设备端口。 */
  exchange(action, input, endpoint, isOpen) {
    return this.queue.run('devices', () => {
      this.sweep()
      if (!isOpen() || this.closed || input?.serverId !== this.serverId) throw deny()
      if (action === 'pair') return this.request(input, endpoint)
      const { deviceId, challenge, signature } = input
      if (this.invitation?.pending && deviceId === this.invitation.pending.deviceId)
        throw failure('pairing_pending', '请在电脑上允许连接。', true)
      const device = this.devices.find((d) => d.deviceId === deviceId)
      if (!device) throw deny()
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
      requireValue(this.sessions.size < 1024, 'session_capacity')
      const accessToken = secret()
      const expiresAt = this.now() + sessionTTL
      this.sessions.set(digest(accessToken), { endpoint, deviceId, expiresAt, isOpen })
      return { accessToken, expiresAt, ttlMs: sessionTTL }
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
  async disconnect() {
    await this.queue.run('devices', () => {
      this.invitation = null
      this.challenges.clear()
      this.sessions.clear()
      for (const device of this.devices) this.onRevoke(device.deviceId)
    })
  }
  async close() {
    this.closed = true
    this.invitation = null
    this.challenges.clear()
    this.sessions.clear()
    await this.queue.run('devices', () => {})
  }
}
