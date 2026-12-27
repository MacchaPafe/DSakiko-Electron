import { createLifecycle } from '../host/lifecycle.js'
import { traceConnection } from './connectivity.js'
import { native } from './bridge.js'

let visible = true
let alerts = false
const observers = new Set()

/** @param {object} event 原生宿主推送的窗口或生命周期状态。 @returns {void} */
export function updateWindow(event) {
  if (typeof event.networkAvailable === 'boolean') {
    traceConnection('系统网络', event.networkAvailable ? '可用' : '不可用', 0)
    window.dsNetwork = event.networkAvailable
    window.dispatchEvent(new Event('android-network'))
  }
  if (event.found) window.dispatchEvent(new CustomEvent('android-found', { detail: event }))
  if (event.insets) {
    const root = document.documentElement
    const { top = 0, bottom = 0, left = 0, right = 0, keyboard = false } = event.insets
    for (const [key, value] of Object.entries({ t: top, b: bottom, l: left, r: right }))
      root.style.setProperty('--safe-' + key, Math.ceil(value / window.devicePixelRatio) + 'px')
    root.style.setProperty(
      '--ime-overlay',
      (event.insets.overlay || 0) / window.devicePixelRatio + 'px'
    )
    root.toggleAttribute('data-keyboard', keyboard)
  }
  if (typeof event.alerts === 'boolean') {
    alerts = event.alerts
    window.dispatchEvent(new Event('android-alerts'))
  }
  if (typeof event.visible === 'boolean' && visible !== event.visible) {
    visible = event.visible
    window.dsVisible = visible
    window.dispatchEvent(new Event('android-visibility'))
    for (const observe of observers) observe(visible)
  }
}

/** @returns {object} 将原生窗口与 WebView 的可见性合并，避免切后台后继续绘制。 */
export function androidLifecycle() {
  return createLifecycle({
    page: document,
    view: window,
    readVisible: async () => visible,
    watchVisible(listener) {
      observers.add(listener)
      return () => observers.delete(listener)
    }
  })
}

/** @returns {void} 仅当顶栏背板发生变化时切换系统图标明暗。 */
export function watchPalette() {
  const root = document.documentElement
  const theme = matchMedia('(prefers-color-scheme: dark)')
  let previous
  function sync() {
    const home = document.querySelector('.home-page')
    const stage =
      !!home &&
      home.hasAttribute('data-sidebar-hidden') &&
      !home.hasAttribute('data-full') &&
      !document.querySelector('dialog[open]')
    const light =
      !stage &&
      (root.dataset.theme === 'light' || (!theme.matches && root.dataset.theme !== 'dark'))
    if (light === previous) return
    previous = light
    void native('palette', { light })
  }
  const observer = new MutationObserver(sync)
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-full', 'data-sidebar-hidden', 'open'],
    childList: true,
    subtree: true
  })
  theme.addEventListener('change', sync)
  sync()
}

export const replyAlerts = {
  get: () => alerts,
  subscribe(notify) {
    window.addEventListener('android-alerts', notify)
    return () => window.removeEventListener('android-alerts', notify)
  },
  async set(active) {
    const granted = await native('alerts', { active })
    updateWindow({ alerts: granted })
    return granted
  },
  settings: () => native('settings'),
  completed() {
    if (alerts && !visible) void native('reply')
  }
}

/** @param {object} computer 已选择的电脑。 @param {Function} retry 只提前重建订阅。 @returns {Function} 连接销毁时取消监听。 */
export function watchReconnect(computer, retry) {
  function wake() {
    if (
      computer.offline &&
      computer.automatic &&
      !computer.retained &&
      !document.hidden &&
      window.dsVisible !== false &&
      window.dsNetwork !== false
    )
      retry()
  }
  window.addEventListener('android-visibility', wake)
  window.addEventListener('android-network', wake)
  document.addEventListener('visibilitychange', wake)
  return () => {
    window.removeEventListener('android-visibility', wake)
    window.removeEventListener('android-network', wake)
    document.removeEventListener('visibilitychange', wake)
  }
}
