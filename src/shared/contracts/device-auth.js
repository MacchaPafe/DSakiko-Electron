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

/** @typedef {{serverId:string,invitation:string,expiresAt:number,endpoint:string,fingerprint?:string}} DeviceInvite 单入口邀请，只有原生端携带公钥指纹。 */

/** @param {DeviceInvite} invite 实际监听的入口。 @returns {string} 密钥材料只放入片段，不随 HTTP 请求发送。 */
export function deviceLink({ endpoint, serverId, fingerprint, invitation, expiresAt }) {
  const target = new globalThis.URL(endpoint)
  const native = target.protocol === 'https:'
  if (
    (!native && target.protocol !== 'http:') ||
    target.origin !== endpoint ||
    !target.port ||
    (native && !fingerprint)
  )
    throw new Error('连接地址无效。')
  const fields = [native ? 'native2' : 'web2', serverId, invitation, expiresAt]
  if (native) fields.push(fingerprint)
  return endpoint + '/connect#' + fields.join('.')
}

/**
 * @param {DeviceInvite} web 网页邀请。
 * @param {DeviceInvite} native 同机的原生邀请。
 * @returns {string} 两个入口各自签名，手机只从链接读取同一主机的 TLS 端口。
 */
export function sharedDeviceLink(web, native) {
  const target = new globalThis.URL(web.endpoint)
  const phone = new globalThis.URL(native.endpoint)
  if (
    target.protocol !== 'http:' ||
    phone.protocol !== 'https:' ||
    target.origin !== web.endpoint ||
    phone.origin !== native.endpoint ||
    target.hostname !== phone.hostname ||
    Number(target.port) < 1024 ||
    Number(phone.port) < 1024 ||
    phone.port === target.port ||
    web.serverId !== native.serverId ||
    web.expiresAt !== native.expiresAt ||
    !native.fingerprint ||
    web.invitation === native.invitation
  )
    throw new Error('连接地址无效。')
  const fields = [
    'pair3',
    web.serverId,
    web.invitation,
    web.expiresAt,
    phone.port,
    native.invitation,
    native.fingerprint
  ]
  return web.endpoint + '/connect#' + fields.join('.')
}

/**
 * @param {string} text 完整链接。
 * @param {'web'|'native'} [preferred] 共用二维码的读取方。返回值只包含该端需要的凭据。
 * @returns {DeviceInvite & {version:number,kind:'native'|'web'}} 单入口邀请不能通过改变协议互换。
 */
export function parseDeviceLink(text, preferred = 'web') {
  try {
    const url = new globalThis.URL(text)
    const shared =
      /^#pair3\.([a-f0-9-]{36})\.([\w-]{43})\.(\d{1,15})\.(\d{4,5})\.([\w-]{43})\.([\w-]{43})$/.exec(
        url.hash
      )
    if (shared) {
      const [, serverId, invitation, expires, port, secret, fingerprint] = shared
      const info = { serverId, expiresAt: Number(expires), version: 3 }
      const web = { ...info, kind: 'web', endpoint: url.origin, invitation }
      const native = {
        ...info,
        kind: 'native',
        endpoint: 'https://' + url.hostname + ':' + port,
        invitation: secret,
        fingerprint
      }
      if (sharedDeviceLink(web, native) === text) return preferred === 'native' ? native : web
    }
    const match =
      /^#(native|web)2\.([a-f0-9-]{36})\.([\w-]{43})\.(\d{1,15})(?:\.([\w-]{43}))?$/.exec(url.hash)
    if (match) {
      const [, kind, serverId, invitation, expires, fingerprint] = match
      const invite = {
        version: 2,
        kind,
        serverId,
        endpoint: url.origin,
        invitation,
        expiresAt: Number(expires),
        ...(fingerprint && { fingerprint })
      }
      if (deviceLink(invite) === text) return invite
    }
  } catch {
    // 统一隐藏错误中的原始链接。
  }
  throw new Error('连接链接无效，请重新复制。')
}
