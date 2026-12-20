import { deviceProtocol, selectProtocol } from '../../../shared/contracts/device-protocol.js'
import { authenticationMessage, pairingMessage } from '../../../shared/contracts/device-auth.js'

/** @param {string} endpoint 服务源。 @param {boolean} web 浏览器只能用当前页面同源，原生宿主要求 HTTPS。 @returns {void} 在发送凭据前检查地址。 */
export function checkDeviceOrigin(endpoint, web) {
  const url = new URL(endpoint)
  if (
    (web
      ? endpoint !== globalThis.location?.origin || !/^https?:$/.test(url.protocol)
      : url.protocol !== 'https:') ||
    url.origin !== endpoint
  )
    throw new Error(web ? '网页只能连接同源服务。' : '需要可信的 HTTPS 地址。')
}

/** @typedef {(action:'pair'|'challenge'|'session',payload:object)=>Promise<object>} Exchange 宿主仅向选定入口发送一次交换，失败抛出问题。 */
/** @typedef {{publicKey:string,sign:(message:string)=>Promise<string>}} DeviceSigner 每台服务器使用独立密钥，私钥留在宿主。 */

/**
 * @param {string} endpoint 宿主已经确认的服务地址，认证请求禁止跨站跳转。
 * @param {typeof fetch} [fetcher] 宿主提供的传输实现。
 * @param {boolean} [web] 仅供 WebUI 使用当前页面同源入口。
 * @returns {Exchange} 仅调用认证入口，不携带桌面令牌。
 */
export function createDeviceExchange(endpoint, fetcher = globalThis.fetch, web = false) {
  checkDeviceOrigin(endpoint, web)
  return async (action, input) => {
    if (!['pair', 'challenge', 'session'].includes(action)) throw new Error('认证操作无效。')
    const negotiate = !web && action === 'session'
    const response = await fetcher(endpoint + '/api/v1/auth/' + action, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(negotiate ? { ...input, protocol: deviceProtocol } : input)
    })
    const { value, problem } = await response.json()
    if (problem)
      throw Object.assign(new Error(problem.message), {
        code: problem.code,
        problem,
        requiresPairing: action === 'challenge' && problem.code === 'unauthorized'
      })
    if (!response.ok || !value) throw new Error('设备认证失败。')
    if (negotiate) {
      const selected = selectProtocol(value.protocol)
      if (selected.error || selected.version !== value.protocol.version)
        throw new Error('电脑端版本过旧，请更新电脑端后再连接。')
    }
    return value
  }
}

/**
 * @param {Exchange} exchange 受信的认证通道。
 * @param {DeviceSigner} signer 只签名应用自己构造的消息。
 * @param {{serverId:string,invitation:string}} invitation 已核对服务器身份的邀请。
 * @param {string} name 电脑确认页显示的设备名。
 * @returns {Promise<{deviceId:string,expiresAt:number}>} 等待电脑确认的设备编号，还不能用于业务。
 */
export async function requestPairing(exchange, signer, { serverId, invitation }, name) {
  const input = { serverId, invitation, name, publicKey: signer.publicKey }
  return exchange('pair', { ...input, signature: await signer.sign(pairingMessage(input)) })
}

/**
 * @param {{serverId:string,deviceId:string,exchange:Exchange,signer:DeviceSigner,now?:()=>number}} options 已配对的身份。
 * @returns {{protocol?:object,getToken:()=>Promise<string>,invalidate:(token:string)=>void}} 当前页面共享一次握手，不持久化临时令牌。
 */
export function createDeviceSession({ serverId, deviceId, exchange, signer, now = Date.now }) {
  let current
  let pending
  async function renew() {
    const started = now()
    const { challenge } = await exchange('challenge', { serverId, deviceId })
    const input = { serverId, deviceId, challenge }
    const { accessToken, ttlMs, protocol } = await exchange('session', {
      ...input,
      signature: await signer.sign(authenticationMessage(input))
    })
    if (!accessToken || !Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('认证响应无效。')
    current = {
      token: accessToken,
      protocol,
      renewAt: started + ttlMs - Math.min(30000, ttlMs / 4)
    }
    return accessToken
  }
  return {
    get protocol() {
      return current?.protocol
    },
    async getToken() {
      if (current && now() < current.renewAt) return current.token
      pending ??= renew().finally(() => {
        pending = null
      })
      return pending
    },
    invalidate(token) {
      if (current?.token === token) current = null
    }
  }
}
