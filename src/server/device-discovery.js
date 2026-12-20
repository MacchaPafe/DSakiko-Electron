import { setTimeout, clearTimeout } from 'node:timers'
import { hostname } from 'node:os'
import { isIP } from 'node:net'
import { Buffer } from 'node:buffer'

/** 只用电脑短名供人辨认，广播不携带持久身份、指纹或配对凭据。 */
/** @returns {string} 用于发现和认证后展示的电脑短名。 */
export function computerName() {
  const label = hostname()
    .split('.')[0]
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
  let name = ''
  for (const letter of label) {
    if (Buffer.byteLength(name + letter) > 48) break
    name += letter
  }
  return name.trim() || 'DSakiko'
}

/**
 * 每个发布者限定一个接口及实际已监听的地址。发现失败时仍可使用邀请直连。
 * @param {{name:string,address:string,port:number}} binding 有效的原生监听。
 * @returns {{status:string,close:()=>Promise<void>}} 关闭时也能取消仍在探测名称的服务。
 */
export function publishDevice({ name, address, port }) {
  let responder
  let closed = false
  let shutdown
  const handle = {
    status: 'starting',
    async close() {
      closed = true
      clearTimeout(timer)
      shutdown ??= responder?.shutdown()
      await shutdown
    }
  }
  const timer = setTimeout(() => {
    handle.status = 'failed'
    void handle.close().catch(() => {})
  }, 10000)
  timer.unref()
  async function announce() {
    const { getResponder } = await import('@homebridge/ciao')
    if (closed) return
    if (!name || isIP(name)) throw new Error('无法确定发现网卡。')
    const ipv6 = isIP(address) === 6
    responder = getResponder({ interface: name, advertiseIpv4: !ipv6, advertiseIpv6: ipv6 })
    const service = responder.createService({
      name: 'DSakiko · ' + computerName(),
      type: 'dsakiko',
      port,
      txt: { v: '1', nearby: '1' },
      restrictedAddresses: [address]
    })
    await service.advertise()
    clearTimeout(timer)
    if (!closed) handle.status = 'published'
  }
  void announce().catch(async () => {
    if (closed) return
    handle.status = 'failed'
    await handle.close().catch(() => {})
  })
  return handle
}
