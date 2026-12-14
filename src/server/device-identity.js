import { createHash, X509Certificate, createPrivateKey, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { generate } from 'selfsigned'
import { readJson, writeJson, requireValue } from '../backend/core/support.js'

/**
 * 每个安装独立持有 TLS 密钥，续证复用原密钥。损坏时禁止静默换身份。
 * @param {string} root 独立于聊天与可导出设置的私有目录。
 * @returns {Promise<{legacy:true}|{serverId:string,fingerprint:string,key:string,cert:string}>} 仅 TLS 监听器取得私钥。
 */
export async function loadDeviceIdentity(root) {
  const path = join(root, 'identity.json')
  const absent = {}
  const stored = await readJson(path, absent)
  const previous = stored === absent ? null : stored
  requireValue(
    stored === absent ||
      (typeof previous?.serverId === 'string' &&
        previous.serverId.length > 0 &&
        typeof previous.cert === 'string' &&
        typeof previous.key === 'string'),
    'invalid_identity'
  )
  // 已有设备记录但服务器身份丢失时拒绝生成新密钥，以便用户恢复原文件。
  if (!previous)
    requireValue(
      (await readJson(join(root, 'devices.json'), absent)) === absent,
      'invalid_identity'
    )
  let identity = previous
  const cert = previous ? new X509Certificate(previous.cert) : null
  if (previous !== null) {
    requireValue(
      previous.serverId && cert.checkPrivateKey(createPrivateKey(previous.key)),
      'invalid_identity'
    )
  }
  if (cert) {
    const curve = cert.publicKey.asymmetricKeyDetails?.namedCurve
    // 旧测试证书和设备表保留在原目录。升级由桌面用户明确触发，绝不继续用旧钥签名。
    if (curve === 'prime256v1') return { legacy: true }
    requireValue(curve === 'secp384r1', 'invalid_identity')
  }
  if (!previous || Date.parse(cert.validTo) < Date.now() + 30 * 86400000) {
    const keyPair = previous && {
      privateKey: previous.key,
      publicKey: cert.publicKey.export({
        format: 'pem',
        type: 'spki'
      })
    }
    const pem = await generate([{ name: 'commonName', value: 'DSakiko' }], {
      keyType: 'ec',
      curve: 'P-384',
      algorithm: 'sha384',
      keyPair,
      notAfterDate: new Date(Date.now() + 365 * 86400000),
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }
      ]
    })
    identity = { serverId: previous?.serverId ?? randomUUID(), key: pem.private, cert: pem.cert }
    await writeJson(path, identity)
  }
  const spki = new X509Certificate(identity.cert).publicKey.export({ type: 'spki', format: 'der' })
  return { ...identity, fingerprint: createHash('sha256').update(spki).digest('base64url') }
}
