import { MAX_UPLOAD_BYTES } from '../../../shared/contracts/assets.js'
import { randomUuid } from '../host/random.js'

const pending = new Map()
const sockets = new Map()
let serial = 0

/** @param {object} bridge 只注入包内主文档的 AndroidX 消息通道。 @param {Function} [onWindow] 窗口状态。 @returns {void} */
export function installBridge(bridge, onWindow) {
  bridge.onmessage = ({ data }) => {
    const event = JSON.parse(data)
    if (!event.id && !event.socket) return onWindow?.(event)
    if (event.socket) {
      sockets.get(event.socket)?.receive(event)
      return
    }
    const task = pending.get(event.id)
    if (!task) return
    pending.delete(event.id)
    if (event.error) task.reject(Object.assign(new Error(event.error.message), event.error))
    else task.resolve(event.value)
  }
}

/** @param {string} op 宿主白名单操作。 @param {object} args 仅该操作所需字段。 @returns {Promise<any>} */
export function native(op, args = {}) {
  const id = String(++serial)
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      window.Sakiko.postMessage(JSON.stringify({ ...args, op, id }))
    } catch (error) {
      pending.delete(id)
      reject(error)
    }
  })
}

class EventSocket extends EventTarget {
  readyState = 0
  socket = randomUuid()
  constructor(url) {
    super()
    sockets.set(this.socket, this)
    native('open', { socket: this.socket, url }).catch(() => this.close())
  }
  receive({ type, data }) {
    if (type === 'close') return this.closed()
    if (type === 'open') this.readyState = 1
    this.dispatchEvent(new MessageEvent(type, { data }))
  }
  send(text) {
    native('send', { socket: this.socket, text })
      .then((ok) => {
        if (!ok) this.close()
      })
      .catch(() => this.close())
  }
  closed() {
    if (!sockets.delete(this.socket)) return
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }
  close() {
    if (this.readyState === 3) return
    this.closed()
    void native('close', { socket: this.socket })
  }
}

// 只改写资源 API 的票据地址，避免改变聊天正文、模型服务地址等业务数据。
export function mapResources(route, result, origin, base) {
  function rewrite(data) {
    if (!data?.url) return
    const url = new URL(data.url)
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/api\/v1\/(assets|previews)\/[\w-]{32}(\/|$)/.test(url.pathname)
    )
      throw new Error('资源不属于当前电脑。')
    data.url = base + url.pathname
  }
  if (
    route === '/api/v1/call/assets/access' ||
    route === '/api/v1/call/onboarding/getBuiltinPreview'
  )
    rewrite(result.value)
  if (route === '/api/v1/call/assets/accessBatch')
    result.value?.forEach((item) => rewrite(item.value))
  return result
}

/** @param {object} computer 当前电脑。 @param {object} protocol 认证结果。 @returns {void} 三种能力共享同一份副本，缺少任一能力时只读已有内容。 */
export function applyProtocol(computer, protocol) {
  if (!computer) return
  const legacy = !['offline-stage', 'offline-history', 'submission-receipt'].every((name) =>
    protocol?.capabilities?.includes(name)
  )
  if (legacy === computer.legacy) return
  computer.legacy = legacy
  computer.onCompatibility?.(legacy)
}

/** @param {string} serverId 当前已授权的电脑。 @param {Function} onLost 身份失效时返回连接页。 @returns {import('../backend/transport.js').BackendTransport} */
export function androidTransport(serverId, onLost, computer) {
  let retry = !!computer?.offline
  let reconnect
  async function request(route, { body, file, signal } = {}) {
    signal?.throwIfAborted()
    try {
      // 只在重建订阅前尝试重新发现电脑。旧写请求的结果未知时绝不重发。
      if (route === '/api/v1/events-ticket' && globalThis.document?.hidden)
        throw Object.assign(new Error('等待回到前台。'), { code: 'offline' })
      if (computer?.offline && (route !== '/api/v1/events-ticket' || !computer.automatic))
        throw Object.assign(Error('连接电脑后可用。'), { code: 'offline' })
      if ((retry || computer?.offline) && route === '/api/v1/events-ticket') {
        reconnect ??= (
          computer
            ? native('resume', { serverId, fingerprint: computer.fingerprint })
            : native('connect', { serverId })
        ).finally(() => {
          reconnect = null
        })
        const info = await reconnect
        applyProtocol(computer, info.protocol)
        window.dispatchEvent(new CustomEvent('android-computer', { detail: info.name }))
        retry = false
      }
      const payload = {
        serverId,
        fingerprint: computer?.fingerprint,
        route,
        body: JSON.stringify(body)
      }
      if (file && route !== '/api/v1/call/assets/upload') throw new Error('上传请求无效。')
      signal?.throwIfAborted()
      const response = file
        ? await withUpload(file, signal, (upload) => native('request', { ...payload, upload }))
        : await native('request', payload)
      signal?.throwIfAborted()
      if (response.protocol) applyProtocol(computer, response.protocol)
      const result = mapResources(
        route,
        JSON.parse(response.data),
        response.origin,
        location.origin + response.prefix
      )
      if (result.problem?.code === 'unauthorized') retry = true
      return { ok: response.ok, result }
    } catch (error) {
      if (['offline', 'identity'].includes(error.code)) retry = true
      if (
        computer &&
        ['permission', 'unauthorized', 'update_client', 'update_desktop'].includes(error.code)
      ) {
        computer.automatic = false
        computer.problem = error.message
        if (error.code === 'unauthorized') computer.retained = true
        throw error
      }
      if (['unauthorized', 'permission', 'update_client', 'update_desktop'].includes(error.code))
        onLost(error)
      throw error
    }
  }
  return { request, openEvents: (url) => new EventSocket(url) }
}

// 每块经 base64 编码后最多 256 KiB。临时文件只用于本次命令，不跨页面持有。
function readChunk(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.readAsDataURL(blob)
  })
}

/** @param {Blob} file 选择的附件或录音。 @param {AbortSignal} signal 取消暂存。 @param {Function} submit 单次命令。 @returns {Promise<object>} */
export async function withUpload(file, signal, submit) {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('单个附件最多 64 MiB。')
  const upload = await native('beginUpload')
  const chunk = 192 * 1024
  try {
    for (let offset = 0; offset < file.size; offset += chunk) {
      signal?.throwIfAborted()
      const data = await readChunk(file.slice(offset, offset + chunk))
      signal?.throwIfAborted()
      await native('appendUpload', { upload, offset, data })
    }
    signal?.throwIfAborted()
    return await submit(upload)
  } finally {
    void native('discardUpload', { upload }).catch(() => {})
  }
}
