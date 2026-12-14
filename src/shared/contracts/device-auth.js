/**
 * 规范化待签名消息。按 UTF-8 编码，ECDSA P-384 / SHA-384，签名为固定 96 字节 r || s。
 * @param {{serverId:string,invitation:string,name:string,publicKey:string}} input 公钥为 SPKI 的无填充 base64url。
 * @returns {string} 签名同时绑定邀请、服务器身份和用户将看到的名称。
 */
export function pairingMessage({ serverId, invitation, name, publicKey }) {
  return JSON.stringify(['dsakiko/pair/v2', serverId, invitation, name, publicKey])
}

/**
 * @param {{serverId:string,deviceId:string,challenge:string}} input 本次认证的一次性随机挑战。
 * @returns {string} 与配对使用不同的签名用途，客户端只签署自己构造的消息。
 */
export function authenticationMessage({ serverId, deviceId, challenge }) {
  return JSON.stringify(['dsakiko/session/v2', serverId, deviceId, challenge])
}

/**
 * 浏览器直接打开网页，原生客户端只解析本地二维码，核验指纹后再连接同一主机的 TLS 端口。
 * @param {{webOrigin:string,endpoint:string,serverId:string,fingerprint:string,invitation:string,expiresAt:number}} invite 两个已绑定的入口。
 * @returns {string} 邀请机密只放在片段中。
 */
export function deviceLink({ webOrigin, endpoint, serverId, fingerprint, invitation, expiresAt }) {
  const target = new globalThis.URL(endpoint)
  const web = new globalThis.URL(webOrigin)
  if (
    target.protocol !== 'https:' ||
    target.origin !== endpoint ||
    web.origin !== webOrigin ||
    web.protocol !== 'http:' ||
    !web.port ||
    !target.port ||
    web.hostname !== target.hostname ||
    web.port === target.port
  )
    throw new Error('连接地址无效。')
  return (
    webOrigin +
    '/connect#' +
    ['v2', serverId, fingerprint, invitation, expiresAt, target.port].join('.')
  )
}

/**
 * @param {string} text 桌面生成的完整邀请。
 * @returns {{version:number,webOrigin:string,endpoint:string,serverId:string,fingerprint:string,invitation:string,expiresAt:number}} 端口不能改变 TLS 对端主机。
 */
export function parseDeviceLink(text) {
  const invalid = () => new Error('连接链接无效，请重新复制。')
  try {
    const url = new globalThis.URL(text)
    const match = /^#v2\.([a-f0-9-]{36})\.([\w-]{43})\.([\w-]{43})\.(\d{1,15})\.(\d{1,5})$/.exec(
      url.hash
    )
    if (!match || !url.hostname) throw invalid()
    const [, serverId, fingerprint, invitation, expires, tlsPort] = match
    const invite = {
      version: 2,
      webOrigin: url.origin,
      endpoint: 'https://' + url.hostname + ':' + tlsPort,
      serverId,
      fingerprint,
      invitation,
      expiresAt: Number(expires)
    }
    if (deviceLink(invite) !== text) throw invalid()
    return invite
  } catch {
    throw invalid()
  }
}
