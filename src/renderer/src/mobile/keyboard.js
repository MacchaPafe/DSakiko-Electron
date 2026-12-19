import { installAndroidViewport } from './android-viewport.js'

/**
 * 部分 Android 浏览器会先恢复键盘占用的高度，再扣回浏览器工具栏。只在这两次通知之间
 * 沿用输入前的上限，避免记录栏向下冲出屏幕又弹回。旋转时废弃旧方向的高度。
 * @param {object} view 当前视口、焦点与键盘遮挡。
 * @param {object|null} previous 前一次测量结果。
 * @returns {object} 可见高度、键盘状态与下次测量的基准。
 */
export function keyboardViewport(view, previous) {
  const { height, width, focused, inset, navigation, visualKeyboard, layoutHeight } = view
  const last = previous?.width === width ? previous : null
  const baseline = last?.baseline ?? height
  const resized = (focused || last?.keyboard) && baseline - height > 100
  const keyboard = Boolean(inset || resized || visualKeyboard)
  const overshoot = !keyboard && Boolean(last?.keyboard) && height > baseline
  let visible = height
  if (inset) visible = Math.min(height, Math.max(1, layoutHeight - inset - navigation))
  if (overshoot) visible = baseline
  return {
    width,
    height: visible,
    baseline: keyboard || overshoot ? baseline : height,
    keyboard,
    overshoot
  }
}

/**
 * @param {() => void} measure 重新测量可见区域。
 * @returns {Function} 只在紧凑布局中跟踪输入前的高度，宽度变化时重新取样。
 */
export function installKeyboard(measure) {
  const android = installAndroidViewport(measure)
  let previous = null
  let timer
  document.addEventListener('fullscreenchange', measure)
  return (mobile, height) => {
    const visualKeyboard = window.innerHeight - height > 100
    const overlay = android?.(mobile, previous?.keyboard, visualKeyboard)
    clearTimeout(timer)
    if (!mobile) {
      previous = null
      return
    }
    const view = keyboardViewport(
      {
        height,
        width: window.innerWidth,
        layoutHeight: window.innerHeight,
        focused: document.activeElement?.matches('textarea, input, [contenteditable="true"]'),
        visualKeyboard,
        ...overlay
      },
      previous
    )
    // 同一帧的 resize 与 visualViewport.resize 可能重复通知。
    if (view.overshoot) {
      timer = setTimeout(() => {
        previous = null
        measure()
      }, 100)
    } else previous = view
    return view
  }
}
