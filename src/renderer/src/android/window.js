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
    const height = (event.insets.overlay || 0) / window.devicePixelRatio
    if ('overlay' in event.insets) positionKeyboard(height, bottom / window.devicePixelRatio)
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

// 高频位移只写到参与动画的元素。避免让整棵对话列表继承逐帧变化的变量。
let keyboardFrame
let keyboardTargets = []
function positionKeyboard(height, inset) {
  cancelAnimationFrame(keyboardFrame)
  keyboardFrame = requestAnimationFrame(() => {
    const story = document.querySelector('.home-page[data-story]')
    if (story) story.style.setProperty('--ime-overlay', height + 'px')
    const sheet = document.querySelector('.computer-menu[open]')
    const stage = document.querySelector('[data-stage-input] .home-stage')
    const targets = []
    function set(element, name, value) {
      if (!element) return
      element.style.setProperty(name, value)
      targets.push([element, name])
    }
    if (height && sheet) {
      set(sheet, '--panel-ime', height + 'px')
      const input = document.activeElement
      if (sheet.contains(input) && input.matches('input, textarea'))
        input.scrollIntoView({ block: 'nearest' })
    } else if (height && stage) {
      const zoom = Math.max(0.56, 1 - (height / window.innerHeight) * 0.72)
      const lift = Math.max(0, height - Math.max(0, Math.ceil(inset) - 5))
      set(stage.querySelector('.home-canvas'), '--keyboard-zoom', zoom)
      for (const node of stage.querySelectorAll('.home-bottom,.mobile-grip'))
        set(node, '--keyboard-lift', -lift + 'px')
    }
    for (const [element, name] of keyboardTargets) {
      if (!targets.some(([next, key]) => element === next && name === key))
        element.style.removeProperty(name)
    }
    keyboardTargets = targets
  })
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
  let overlay = false
  function sync() {
    const home = document.querySelector('.home-page')
    const dialog = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
    const next = dialog
      ? dialog.matches('.computer-menu')
      : !!home?.hasAttribute('data-stage-input')
    if (overlay !== next) {
      overlay = next
      void native('imeOverlay', { active: overlay })
    }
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
    attributeFilter: ['data-theme', 'data-stage-input', 'data-full', 'data-sidebar-hidden', 'open'],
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
