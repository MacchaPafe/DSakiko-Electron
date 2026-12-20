import { useSyncExternalStore } from 'react'
import { installKeyboard } from './keyboard.js'
import { installTapFeedback } from '../app/tap-feedback.js'

// 仅 WebUI 和 Android 入口安装，Electron 小窗口仍然使用桌面交互。
const listeners = new Set()
let compact = false
function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** @returns {boolean} 当前是否使用 WebUI 紧凑布局。 */
export function useMobileLayout() {
  return useSyncExternalStore(subscribe, () => compact)
}

/** @returns {void} 软键盘和浏览器工具条只改变可见区域，不参与横竖屏判断。 */
export function installMobileLayout() {
  installTapFeedback()
  const root = document.documentElement
  const query = window.matchMedia(
    '(max-width: 899px), (pointer: coarse) and (max-width: 1100px) and (max-height: 600px)'
  )
  const viewport = window.visualViewport
  const keyboard = installKeyboard(measure)
  const miui = /Android.*MiuiBrowser\//i.test(navigator.userAgent)
  function measure() {
    const android = root.hasAttribute('data-android')
    const next = android || query.matches
    const visibleHeight = Math.round(viewport?.height ?? window.innerHeight)
    const view = android ? { height: window.innerHeight } : keyboard(next, visibleHeight)
    if (next) {
      root.style.setProperty('--mobile-height', view.height + 'px')
      root.style.setProperty(
        '--mobile-offset',
        Math.round(android ? 0 : (viewport?.offsetTop ?? 0)) + 'px'
      )
      if (!android) root.toggleAttribute('data-keyboard', view.keyboard)
    } else if (compact) {
      root.removeAttribute('data-keyboard')
      root.style.removeProperty('--mobile-height')
      root.style.removeProperty('--mobile-offset')
    }
    if (next === compact) return
    compact = next
    root.toggleAttribute('data-mobile', compact)
    root.toggleAttribute('data-miui', compact && miui)
    for (const listener of listeners) listener()
  }
  window.addEventListener('resize', measure)
  query.addEventListener('change', measure)
  viewport?.addEventListener('resize', measure)
  viewport?.addEventListener('scroll', measure)
  measure()
}

/** @returns {{restore: () => void, acquired: boolean}} 只跟踪本次请求成功的全屏与方向锁。 */
export function requestStoryDisplay() {
  let active = true
  let locked = false
  let acquired = false
  const root = document.documentElement
  const own = !document.fullscreenElement && !!root.requestFullscreen
  function restore() {
    active = false
    if (locked) window.screen.orientation?.unlock?.()
    locked = false
    if (acquired && document.fullscreenElement === root)
      void document.exitFullscreen().catch(() => {})
    acquired = false
  }
  async function enter() {
    try {
      if (own) {
        await root.requestFullscreen()
        acquired = true
      }
      if (!active) return restore()
      if (window.screen.orientation?.lock) {
        await window.screen.orientation.lock('landscape')
        locked = true
        if (!active) restore()
      }
    } catch {
      /* 不支持或被拒绝时由页面提示手动旋转。 */
    }
  }
  void enter()
  return {
    restore,
    get acquired() {
      return acquired
    }
  }
}
