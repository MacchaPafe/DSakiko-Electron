import { p384 } from '@noble/curves/nist.js'

const encode = (bytes) =>
  globalThis
    .btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
// SubjectPublicKeyInfo 固定头只描述 id-ecPublicKey、secp384r1 和未压缩公钥的长度。
const prefix = Uint8Array.from('3076301006072a8648ce3d020106052b81040022036200'.match(/../g), (n) =>
  parseInt(n, 16)
)

/** @typedef {{publicKey:string,privateKey?:CryptoKey,secret?:Uint8Array}} BrowserKey 两种存储方式只保留对应的一种私钥。 */
/** @typedef {BrowserKey & {serverId:string,deviceId:string}} BrowserIdentity 单个浏览器来源的设备凭据。 */
/** @returns {Promise<BrowserKey>} 安全上下文优先保存不可导出的 CryptoKey。普通 HTTP 下需要可序列化的私钥。 */
async function browserKey() {
  const { subtle } = globalThis.crypto
  if (subtle) {
    const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, [
      'sign',
      'verify'
    ])
    return {
      privateKey: pair.privateKey,
      publicKey: encode(await subtle.exportKey('spki', pair.publicKey))
    }
  }
  const secret = p384.utils.randomSecretKey()
  return { secret, publicKey: encode([...prefix, ...p384.getPublicKey(secret, false)]) }
}

/** @param {BrowserKey} key 浏览器本地身份。 @returns {import('@/backend/device-session.js').DeviceSigner} 两种实现共用 P1363 格式。 */
export function browserSigner(key) {
  return {
    publicKey: key.publicKey,
    async sign(message) {
      const data = new globalThis.TextEncoder().encode(message)
      return encode(
        key.secret
          ? p384.sign(data, key.secret)
          : await globalThis.crypto.subtle.sign(
              { name: 'ECDSA', hash: 'SHA-384' },
              key.privateKey,
              data
            )
      )
    }
  }
}

// 只在事务中决定由哪个标签页发送申请。密钥生成和网络请求都在事务之外。
function identityTransaction(update) {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open('dsakiko-devices', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('identity')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('identity', update ? 'readwrite' : 'readonly')
      const store = tx.objectStore('identity')
      const current = store.get('current')
      let result
      if (update) {
        const pending = store.get('pending')
        pending.onsuccess = () => {
          result = update(store, current.result, pending.result)
        }
      }
      tx.oncomplete = () => resolve(update ? result : current.result)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

/** @returns {Promise<BrowserIdentity|undefined>} 同源浏览器下次访问沿用身份。 */
export function browserIdentity() {
  return identityTransaction()
}

/**
 * @param {string} serverId 本次扫码的服务端。
 * @param {string} name 浏览器推断的名称。
 * @param {string|undefined} previousId 刚刚确认不可用的旧设备编号。
 * @param {(key:BrowserKey,name:string)=>Promise<{deviceId:string}>} submit 提交签名申请。
 * @returns {Promise<BrowserIdentity>} 同一浏览器的所有标签页复用同一份待批准身份。
 */
export async function joinBrowserDevice(serverId, name, previousId, submit) {
  const timeout = 5000
  const key = await browserKey()
  for (;;) {
    const claim = await identityTransaction((store, current, pending) => {
      if (current && current.deviceId !== previousId) return { current }
      const sameServer = pending?.serverId === serverId
      const now = Date.now()
      if (sameServer && pending.retryAt > now && pending.retryAt <= now + timeout) return null
      // 提交页关闭或响应丢失时，另一页仍用原密钥和名称重试，不会被当作另一台设备。
      const next = sameServer ? pending : { serverId, key, name }
      next.retryAt = now + timeout
      store.put(next, 'pending')
      return next
    })
    if (!claim) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      continue
    }
    if (claim.current) return claim.current
    let response
    try {
      response = await submit(claim.key, claim.name)
    } catch (error) {
      // 已知本次请求结束就让出发送权。网络报错时后端可能已经收到了申请，要保留原密钥。
      const latest = await identityTransaction((store, current, pending) => {
        if (pending?.key.publicKey === claim.key.publicKey && pending.retryAt === claim.retryAt) {
          if (error.problem) store.delete('pending')
          else store.put({ ...pending, retryAt: 0 }, 'pending')
        }
        return current
      })
      if (latest && latest.deviceId !== previousId) return latest
      throw error
    }
    const record = { ...claim.key, serverId, deviceId: response.deviceId }
    return identityTransaction((store, current, pending) => {
      if (current && current.deviceId !== previousId) return current
      if (pending?.key.publicKey === record.publicKey) {
        store.put(record, 'current')
        store.delete('pending')
      }
      return record
    })
  }
}
