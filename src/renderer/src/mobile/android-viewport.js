/**
 * @param {() => void} measure 重新读取可见区域。
 * @returns {Function|null} Android 浏览器的键盘遮挡和系统导航区。
 */
export function installAndroidViewport(measure) {
  if (document.documentElement.hasAttribute('data-android')) return null
  const meta = document.querySelector('meta[name="viewport"]')
  const edge = /EdgA\//.test(navigator.userAgent)
  const chrome = /Android.*Chrome\/[\d.]+ Mobile Safari\/[\d.]+$/.test(navigator.userAgent)
  if (!meta || !(edge || chrome)) return null
  const original = meta.content
  // 局域网 HTTP 下没有 navigator.virtualKeyboard，CSS 环境变量仍能随输入法变化。
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;width:env(safe-area-max-inset-bottom,0px);height:env(keyboard-inset-height,1px)'
  document.body.append(probe)
  const canOverlay = probe.offsetHeight === 0
  new ResizeObserver(measure).observe(probe)
  if (!edge) {
    let automatic = false
    return (mobile, keyboard, visualKeyboard) => {
      const fullscreen =
        mobile && document.fullscreenElement && window.innerWidth > window.innerHeight
      const inset = canOverlay ? probe.offsetHeight : 0
      // Chrome 在键盘弹出时可能扣除开孔宽度，却仍按 cover 在另一侧留下同宽白边。
      // 只在观察到该问题时暂交给系统处理安全区，按覆盖高度避让键盘及手势条。
      if (automatic && (!fullscreen || (!visualKeyboard && !inset))) {
        automatic = false
        meta.content = original
      } else if (!automatic && fullscreen && visualKeyboard && hasCutoutGap()) {
        automatic = true
        const policy = canOverlay ? ', interactive-widget=overlays-content' : ''
        meta.content = original.replace('viewport-fit=cover', 'viewport-fit=auto') + policy
      }
      if (automatic && inset) {
        return { inset, navigation: 0, layoutHeight: window.screen.height }
      }
    }
  }
  let navigation = probe.offsetWidth
  return (mobile, keyboard) => {
    // 普通模式让浏览器扣除键盘，避免重复扣减底栏。全屏时同步缩放会额外扣除
    // 摄像头开孔的宽度，因此改用键盘覆盖模式，并保留全屏前测得的系统导航区。
    const overlay = canOverlay && !!document.fullscreenElement
    const policy = overlay ? 'overlays-content' : 'resizes-content'
    const content = mobile ? original + ', interactive-widget=' + policy : original
    if (meta.content !== content) meta.content = content
    const inset = mobile && overlay ? probe.offsetHeight : 0
    document.documentElement.toggleAttribute('data-edge-overlay', inset > 0)
    if (mobile && !overlay && !keyboard && probe.offsetWidth) navigation = probe.offsetWidth
    return { inset, navigation }
  }
}

// auto 生效后安全区会变为 0，故只在首次切换时比较，并容许设备像素取整。
function hasCutoutGap() {
  const gap = window.screen.width - window.innerWidth
  if (gap <= 2) return false
  const style = getComputedStyle(document.documentElement)
  const left = parseFloat(style.getPropertyValue('--safe-l'))
  const right = parseFloat(style.getPropertyValue('--safe-r'))
  return Math.abs(gap - left - right) <= 2
}
