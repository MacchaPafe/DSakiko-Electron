import { eventProbe, requestProbe, traceConnection } from './connectivity.js'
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
  pendingSubscriptions = new Map()
  readyState = 0
  socket = randomUuid()
  constructor(url, computer) {
    super()
    this.computer = computer
    this.probe = eventProbe(
      (message) => this.send(JSON.stringify(message)),
      () => this.close()
    )
    sockets.set(this.socket, this)
    native('open', { socket: this.socket, url })
      .then(() => {
        // 原生打开任务在工作线程执行，页面可能已在任务开始前关闭了通道。
        if (this.readyState === 3) return native('close', { socket: this.socket })
      })
      .catch(() => this.close())
  }
  receive({ type, data, code }) {
    if (type === 'close') return this.closed(code)
    if (type === 'open') {
      this.readyState = 1
      this.visibility()
    }
    if (type === 'message') this.lastPacket = performance.now()
    if (type === 'message' && this.warming) {
      this.warming = false
      void native('routeHealthy').catch(() => {})
    }
    if (type === 'message' && this.computer?.capabilities?.has('event-probe')) {
      let message
      try {
        message = JSON.parse(data)
      } catch {
        return
      }
      if (message.kind === 'probe-ack') {
        this.probe.received(message.id)
        return
      }
      const sub = this.pendingSubscriptions.get(message.id)
      if (sub)
        traceConnection(
          '订阅首包',
          message.kind === 'subscription-error' ? '失败' : 'ok',
          performance.now() - sub.start
        )
      this.settled(message.id)
      this.probe.received()
    }
    this.dispatchEvent(new MessageEvent(type, { data }))
  }
  visibility(wake = false) {
    if (this.readyState !== 1) return
    const capable = this.computer?.capabilities?.has('event-probe')
    if (document.hidden || window.dsVisible === false || window.dsNetwork === false) {
      this.pause()
      if (!capable || window.dsNetwork === false) this.close()
    } else if (capable) {
      this.probe.start(wake)
      if (wake) this.probe.check()
    } else if (wake) this.close()
  }
  networkChanged() {
    this.warming = true
    void native('warm').catch(() => {})
    // 切网初期有时仍能通过旧链路应答。网络稳定后只补查一次，近期有数据则跳过。
    clearTimeout(this.recheck)
    this.recheck = setTimeout(() => {
      if (this.readyState === 1 && performance.now() - (this.lastPacket ?? -Infinity) >= 1000)
        this.probe.check()
    }, 2000)
  }
  settled(id) {
    clearTimeout(this.pendingSubscriptions.get(id)?.timer)
    this.pendingSubscriptions.delete(id)
  }
  pause() {
    clearTimeout(this.recheck)
    this.probe.pause()
    for (const id of this.pendingSubscriptions.keys()) this.settled(id)
  }
  send(text) {
    if (this.computer?.capabilities?.has('event-probe')) {
      const { kind, id } = JSON.parse(text)
      if (kind === 'unsubscribe') this.settled(id)
      if (kind === 'subscribe' && !document.hidden && window.dsVisible !== false) {
        this.settled(id)
        this.pendingSubscriptions.set(id, {
          start: performance.now(),
          timer: setTimeout(() => {
            this.settled(id)
            this.probe.check()
          }, 3000)
        })
      }
    }
    native('send', { socket: this.socket, text })
      .then((ok) => {
        if (!ok) this.close()
      })
      .catch(() => this.close())
  }
  closed(code) {
    if (!sockets.delete(this.socket)) return
    this.pause()
    if (this.readyState === 1 && this.computer && code !== 4009)
      void native('routeLost').catch(() => {})
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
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

/** @param {object} computer 当前电脑。 @param {object} protocol 认证结果。 @returns {void} 每轮认证后重新计算各项能力。 */
export function applyProtocol(computer, protocol) {
  if (!computer) return
  const next = new Set(protocol?.capabilities ?? [])
  if (
    computer.capabilities?.size === next.size &&
    [...next].every((cap) => computer.capabilities.has(cap))
  )
    return
  computer.capabilities = next
  computer.onCapabilities?.(computer.capabilities)
  const legacy = !computer.capabilities.has('offline-stage')
  if (legacy === computer.legacy) return
  computer.legacy = legacy
  computer.onCompatibility?.(legacy)
}

/** @param {string} serverId 当前已授权的电脑。 @param {Function} onLost 身份失效时返回连接页。 @returns {import('../backend/transport.js').BackendTransport} */
export function androidTransport(serverId, onLost, computer) {
  let retry = !!computer?.offline
  let reconnect, events
  const paused = () =>
    globalThis.document?.hidden ||
    window.dsVisible === false ||
    window.dsNetwork === false ||
    computer?.automatic === false
  const probe = requestProbe(
    async () => {
      if (paused()) return
      const result = await native('request', {
        route: '/api/v1/health',
        serverId,
        fingerprint: computer?.fingerprint
      })
      if (!result.ok || JSON.parse(result.data).status !== 'running') throw Error('健康检查失败')
    },
    () => {
      if (!paused()) {
        retry = true
        events?.close()
      }
    }
  )
  const wake = (event) => {
    if (paused()) probe.success()
    else if (
      event.type === 'android-network' &&
      events?.readyState === 1 &&
      computer?.capabilities?.has('event-probe')
    ) {
      events.networkChanged()
    }
    events?.visibility(true)
  }
  window.addEventListener('android-visibility', wake)
  window.addEventListener('android-network', wake)
  globalThis.document?.addEventListener?.('visibilitychange', wake)
  async function request(route, { body, file, signal } = {}) {
    signal?.throwIfAborted()
    const start = performance.now()
    let timeout
    const ticket = route === '/api/v1/events-ticket'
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
      // 冷启动时先等本轮认证协商，旧电脑仍收到原有的命令回执字段。
      if (ticket && body?.event && !computer?.capabilities?.has('event-takeover')) {
        body = { ...body }
        delete body.event
      }
      const payload = {
        serverId,
        fingerprint: computer?.fingerprint,
        route,
        body: JSON.stringify(body)
      }
      if (file && route !== '/api/v1/call/assets/upload') throw new Error('上传请求无效。')
      signal?.throwIfAborted()
      if (computer && /\/(getOfflineCatalog|getOfflineIndex|listChats)$/.test(route))
        timeout = setTimeout(() => {
          if (!signal?.aborted && !paused()) probe.suspect()
        }, 3000)
      const response = file
        ? await withUpload(file, signal, (upload) => native('request', { ...payload, upload }))
        : await native('request', payload)
      signal?.throwIfAborted()
      probe.success()
      if (ticket || timeout)
        traceConnection(ticket ? '订阅票据' : '目录', 'ok', performance.now() - start)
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
      if (signal?.aborted) throw error
      if (ticket || timeout)
        traceConnection(
          ticket ? '恢复连接' : '目录',
          error.code ?? 'unknown',
          performance.now() - start
        )
      if (error.code === 'offline') {
        if (ticket || !computer) retry = true
        else if (!file && !paused()) probe.error()
      }
      if (computer && ['identity', 'certificate_time', 'tls'].includes(error.code)) {
        computer.automatic = false
        computer.problem = error.message
        computer.issue = error.code
        retry = true
        error.problem = { code: error.code, message: error.message, retryable: false }
        error.pauseRetry = true
        events?.close()
      }
      if (
        computer &&
        ['permission', 'unauthorized', 'update_client', 'update_desktop'].includes(error.code)
      ) {
        computer.automatic = false
        computer.issue = error.code
        computer.problem = error.message
        error.problem = { code: error.code, message: error.message, retryable: false }
        error.pauseRetry = true
        if (error.code === 'unauthorized') computer.retained = true
        events?.close()
        throw error
      }
      if (['unauthorized', 'permission', 'update_client', 'update_desktop'].includes(error.code))
        onLost(error)
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }
  function dispose() {
    probe.success()
    window.removeEventListener('android-visibility', wake)
    window.removeEventListener('android-network', wake)
    globalThis.document?.removeEventListener?.('visibilitychange', wake)
  }
  return {
    request,
    paused,
    managesRetry: !!computer,
    dispose,
    openEvents: (url) => {
      events = new EventSocket(url, computer)
      return events
    }
  }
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
