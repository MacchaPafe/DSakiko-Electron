import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { requireValue } from '../backend/core/support.js'

const token = (value) => typeof value === 'string' && /^[\w-]{43}$/.test(value)
const hash = (input) => createHash('sha256').update(JSON.stringify(input)).digest()

/** 仅由 DeviceAuthority 的串行队列访问。附近申请不占用扫码邀请，也不能通过网页入口使用。 */
export class NearbyPairing {
  until = 0
  next = 0
  current = null

  watch(now, visible) {
    this.until = visible ? now + 4500 : 0
    if (!visible) this.current = null
  }

  sweep(now) {
    if (now >= this.until || now >= this.current?.expiresAt) this.current = null
  }

  describe() {
    const item = this.current
    if (!item?.pending) return null
    const {
      id,
      expiresAt,
      digits,
      pending: { name, deviceId }
    } = item
    return { id, expiresAt, digits, pending: { deviceId, name, kind: 'native' } }
  }

  // 先固定双方的身份与手机随机数承诺，再生成电脑随机数。六位数字由两端分别计算，不在网络传输。
  exchange(input, endpoint, authority, verifyProof, checkName) {
    const now = authority.now()
    const { serverId, fingerprint } = authority
    const { step, commitment, name, publicKey, nonce, id } = input
    if (step === 'hello') {
      const ready = now < this.until && !this.current && now >= this.next
      return ready ? { serverId, version: 1, ready } : { version: 1, ready }
    }
    requireValue(input.serverId === serverId && input.fingerprint === fingerprint, 'identity')
    const item = this.current
    if (step === 'begin') {
      if (now >= this.until || item || now < this.next) return { waiting: true }
      checkName(name)
      requireValue(
        token(commitment) && typeof publicKey === 'string' && publicKey.length === 160,
        'invalid_request'
      )
      requireValue(
        !authority.devices.some((device) => device.publicKey === publicKey),
        'already_paired'
      )
      const challenge = randomBytes(32).toString('base64url')
      this.current = {
        id: randomUUID(),
        endpoint,
        commitment,
        challenge,
        name,
        publicKey,
        expiresAt: now + 10000
      }
      this.next = now + 2000
      return { id: this.current.id, challenge }
    }
    requireValue(
      item && item.id === id && item.endpoint === endpoint,
      'pairing_expired',
      '本次连接已结束，请重新申请。'
    )
    if (step === 'cancel') {
      this.current = null
      return { cancelled: true }
    }
    requireValue(step === 'confirm' && !item.pending && token(nonce), 'invalid_request')
    const identity = [serverId, fingerprint, item.publicKey, item.name, nonce]
    const transcript = [...identity, id, item.challenge]
    requireValue(
      hash(['dsakiko/nearby/commit/v1', ...identity]).toString('base64url') === item.commitment &&
        verifyProof(
          item.publicKey,
          JSON.stringify(['dsakiko/nearby/proof/v1', ...transcript]),
          input.signature
        ),
      'invalid_proof'
    )
    const number = hash(['dsakiko/nearby/compare/v1', ...transcript]).readUInt32BE(0) % 1000000
    item.digits = String(number).padStart(6, '0')
    item.pending = {
      deviceId: randomUUID(),
      name: item.name,
      publicKey: item.publicKey,
      kind: 'native'
    }
    item.expiresAt = now + 120000
    return { deviceId: item.pending.deviceId, expiresAt: item.expiresAt }
  }
}
