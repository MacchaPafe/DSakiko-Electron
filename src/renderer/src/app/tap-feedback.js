import { optionalPlatform } from '../host/platform.js'
import { playRing } from './star-chime.js'
import { sparkle } from './tap-stars.js'

function read(key) {
  try {
    // 配对页面还未安装宿主，与浏览器宿主共用同一设备命名空间。
    const host = optionalPlatform()
    const value = host
      ? host.preferences.device.getItem(key)
      : localStorage.getItem('dsakiko.ui.' + key)
    return JSON.parse(value)
  } catch {
    return null
  }
}

/** @param {'tapSound'|'tapStars'} key 本机偏好。 @returns {boolean} 不以屏幕宽度推断是否为 APK。 */
export function tapEnabled(key) {
  const saved = read(key)
  if (typeof saved === 'boolean') return saved
  return key === 'tapStars' || document.documentElement.hasAttribute('data-android')
}

/** @returns {void} 舞台静音期间也不播放界面音效。 */
export function previewTapSound() {
  if (!read('playback')?.muted) void playRing()
}

/** @returns {void} 每个入口安装一次。只观察原始手势，不捕获指针或阻止页面操作。 */
export function installTapFeedback() {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  let press = null
  let tapped = false
  function begin(event) {
    tapped = false
    press = event.isPrimary && event.button === 0 ? event : null
  }
  function move(event) {
    if (
      press &&
      (press.pointerId !== event.pointerId ||
        Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 6)
    )
      press = null
  }
  function cancel() {
    press = null
    tapped = false
  }
  function finish(event) {
    move(event)
    tapped = !!press && event.timeStamp - press.timeStamp <= 550
    press = null
    if (!tapped || !event.isTrusted || reduce.matches || !(event.target instanceof Element)) return
    if (tapEnabled('tapStars')) sparkle(event)
  }
  function click(event) {
    // 使用真正的按钮激活事件，排除拖动后补发的 click、快捷键和脚本触发的操作。
    if (!tapped || !event.isTrusted || !event.detail || !(event.target instanceof Element)) return
    tapped = false
    const button = event.target.closest('button,[role="button"]')
    if (
      !button ||
      button.matches(
        ':disabled,[aria-disabled="true"],[role="switch"],.story-next,.stage-mute,.toolbar-grip'
      ) ||
      button.closest('.home-voice-input')
    )
      return
    if (tapEnabled('tapSound')) previewTapSound()
  }
  window.addEventListener('pointerdown', begin, true)
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointercancel', cancel, true)
  window.addEventListener('pointerup', finish, true)
  window.addEventListener('click', click, true)
  window.addEventListener('blur', cancel)
}
