import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { request, signer } from '../../tests/device-client.js'
import { parseDeviceLink } from '../../src/shared/contracts/device-auth.js'
import {
  createDeviceExchange,
  createDeviceSession,
  requestPairing
} from '../../src/renderer/src/backend/device-session.js'

// 此连接只取得证书，不发送任何应用数据。先核对从桌面复制的指纹，再交给 HTTPS 验证证书和本机地址。
async function trustedCertificate({ endpoint, fingerprint }) {
  const url = new URL(endpoint)
  if (url.hostname !== '127.0.0.1' || !url.port) throw new Error('测试工具仅支持本机地址。')
  const socket = connect({
    host: url.hostname,
    port: Number(url.port),
    minVersion: 'TLSv1.3',
    rejectUnauthorized: false
  })
  socket.setTimeout(4000, () => socket.destroy(new Error('连接超时。')))
  try {
    await once(socket, 'secureConnect')
    const cert = socket.getPeerX509Certificate()
    const spki = cert.publicKey.export({ format: 'der', type: 'spki' })
    if (createHash('sha256').update(spki).digest('base64url') !== fingerprint)
      throw new Error('服务器公钥与邀请不符。')
    return cert.toString()
  } finally {
    socket.destroy()
  }
}

async function run() {
  console.log('粘贴桌面端生成的邀请链接，然后按回车。')
  const input = createInterface({ input: process.stdin, terminal: Boolean(process.stdin.isTTY) })
  const [line] = await once(input, 'line')
  input.close()
  const invite = parseDeviceLink(line.trim(), 'native')
  if (invite.kind !== 'native') throw new Error('请复制手机客户端的配对链接。')
  if (invite.expiresAt <= Date.now()) throw new Error('邀请已过期。')
  const ca = await trustedCertificate(invite)
  const exchange = createDeviceExchange(invite.endpoint, (url, options) =>
    request(ca, url, options)
  )
  const key = await signer()
  const { deviceId, expiresAt } = await requestPairing(exchange, key, invite, '本机连接测试')
  console.log('请在桌面端允许「本机连接测试」连接。')
  const session = createDeviceSession({
    serverId: invite.serverId,
    deviceId,
    exchange,
    signer: key
  })
  while (Date.now() < expiresAt) {
    try {
      const token = await session.getToken()
      const health = await request(ca, invite.endpoint + '/api/v1/health', {
        headers: { Authorization: 'Bearer ' + token }
      })
      if (!health.ok || (await health.json()).status !== 'running')
        throw new Error('未能确认服务状态。')
      console.log(
        '协商业务协议',
        session.protocol.version,
        session.protocol.capabilities.join('、')
      )
      console.log('连接成功。测试密钥仅在本次运行中有效，请在桌面端撤销测试设备。')
      return
    } catch (error) {
      if (error.code !== 'pairing_pending') throw error
      await delay(750)
    }
  }
  throw new Error('邀请已过期。')
}

run().catch((error) => {
  console.error(error.code === 'unauthorized' ? '邀请已失效或未获允许。' : error.message)
  process.exitCode = 1
})
