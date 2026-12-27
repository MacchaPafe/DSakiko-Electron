import { checkDeviceOrigin } from './device-session.js'
/**
 * @typedef {object} BackendTransport
 * @property {boolean} [managesRetry] 宿主已负责恢复间隔。
 * @property {(route:string,options:{body?:object,file?:Blob,signal?:AbortSignal})=>Promise<{ok:boolean,result:object}>} request 一次发送，不重试。宿主负责凭据、表单和响应解码。
 * @property {(url:string)=>Pick<WebSocket,'addEventListener'|'readyState'|'send'|'close'>} openEvents 消费一次性事件地址。原生宿主可将消息桥接为相同事件。
 */

/**
 * HTTP 实现。Electron 使用本机凭据，已配对设备可提供按需续期的会话。
 * @param {{baseUrl:string,web?:boolean,token?:string,session?:{getToken:()=>Promise<string>,invalidate:(token:string)=>void},fetch?:typeof fetch,WebSocket?:typeof WebSocket}} options 宿主确认过的连接。
 * @returns {BackendTransport} 业务客户端无需接触访问令牌或网络库。
 */
export function createHttpTransport({
  baseUrl,
  token,
  session,
  web = false,
  fetch: fetcher = globalThis.fetch,
  WebSocket: Socket = globalThis.WebSocket
}) {
  // 桌面 bootstrap 可以使用进程内约定的回环 HTTP。WebUI 额外允许当前页面同源 HTTP。
  if (session) checkDeviceOrigin(baseUrl, web)
  return {
    async request(route, { body, file, signal }) {
      const credential = session ? await session.getToken() : token
      const headers = { Authorization: 'Bearer ' + credential }
      const init = { headers, signal, redirect: 'error', cache: 'no-store' }
      if (body !== undefined) {
        init.method = 'POST'
        const payload = JSON.stringify(body)
        if (file) {
          const form = new FormData()
          form.append('command', payload)
          form.append('file', file, 'attachment')
          init.body = form
        } else {
          headers['Content-Type'] = 'application/json'
          init.body = payload
        }
      }
      const response = await fetcher(baseUrl + route, init)
      const result = await response.json()
      // 未知结果绝不自动重发，下一次请求再触发认证。
      if (result.problem?.code === 'unauthorized') session?.invalidate(credential)
      return { ok: response.ok, result }
    },
    openEvents(url) {
      if (session && new URL(url).origin !== baseUrl.replace(/^http/, 'ws'))
        throw new Error('事件连接与所选服务器不一致。')
      return new Socket(url)
    }
  }
}
