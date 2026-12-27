/** @param {Function} publish 更新顶栏。 @returns {object} 中断计时跨重试保留，安全异常立即展示。 */
export function connectionNotice(publish) {
  let reconnect, offline
  function clear() {
    clearTimeout(reconnect)
    clearTimeout(offline)
    reconnect = offline = undefined
  }
  function change({ connected, automatic = true, problem, network = true, elapsed = 0 }) {
    if (connected || problem || !automatic || !network) {
      clear()
      publish(connected ? '' : problem || '离线')
      return
    }
    if (offline !== undefined) return
    // 侧栏、剧情和纯净模式会卸载状态按钮，重新挂载时沿用连接本身的中断时间。
    if (elapsed >= 10000) return publish('离线')
    if (elapsed >= 500) publish('正在重新连接')
    else reconnect = setTimeout(() => publish('正在重新连接'), 500 - elapsed)
    offline = setTimeout(() => publish('离线'), 10000 - elapsed)
  }
  return { change, clear }
}

/** @param {Function} send 在当前事件通道上发探测。 @param {Function} failed 只关闭本代连接。
 * @returns {object} 前台空闲和按需确认共用一个超时窗口。 */
export function eventProbe(send, failed) {
  let active = false,
    timer,
    pending,
    serial = 0
  function pause() {
    active = false
    clearTimeout(timer)
    pending = null
  }
  function check() {
    if (!active || pending) return
    clearTimeout(timer)
    pending = 'probe-' + ++serial
    timer = setTimeout(() => {
      pause()
      failed()
    }, 4000)
    send({ kind: 'probe', id: pending })
  }
  function received(id) {
    if (!active || (id && id !== pending)) return
    clearTimeout(timer)
    pending = null
    timer = setTimeout(check, 15000)
  }
  function start(immediate = false) {
    if (active) return
    active = true
    if (immediate) check()
    else received()
  }
  return { pause, check, received, start }
}

/** @param {Function} probe 一次只读健康检查。 @param {Function} failed 当前通信仍失败时恢复连接。
 * @returns {object} 普通响应使之前的疑似故障过期。 */
export function requestProbe(probe, failed) {
  let previous,
    checking,
    generation = 0
  function success() {
    generation++
    previous = undefined
    checking = null
  }
  function suspect() {
    if (checking) return
    const epoch = generation
    checking = Promise.resolve()
      .then(probe)
      .then(
        () => {
          if (epoch === generation) success()
        },
        () => {
          if (epoch !== generation) return
          success()
          failed()
        }
      )
  }
  function error() {
    const now = Date.now()
    if (previous != null && now - previous <= 5000) suspect()
    previous = now
  }
  return { success, error, suspect }
}

const samples = []
/** @param {string} phase 固定阶段名称。 @param {string} status 公开错误类别。 @param {number} elapsed 耗时。 */
export function traceConnection(phase, status, elapsed) {
  if (globalThis.localStorage?.getItem('dsakiko.ui.android.developer') !== 'true') return
  samples.push({ phase, status, ms: Math.round(elapsed) })
  if (samples.length > 30) samples.shift()
}
export function connectionSamples() {
  return samples.slice().reverse()
}
export function clearSamples() {
  samples.length = 0
}
