import { flushSync } from 'react-dom'

// Android 宿主决定是否完成。进度只驱动外观，不触发返回、保存或历史写入。
function destination() {
  const popup = Array.from(document.querySelectorAll(':popover-open')).at(-1)
  if (popup) return { element: popup, kind: 'plain' }
  const dialog = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
  if (dialog) {
    const page = dialog.querySelector('.floating-dialog-page:not([hidden])')
    const main = page?.querySelector('.settings-main:not([hidden])')
    let kind = dialog.dataset.backView ?? 'plain'
    if (main?.querySelector('.mobile-settings-back[aria-label="返回设置目录"]')) kind = 'settings'
    if (dialog.classList.contains('offline-chat-page')) kind = 'sheet'
    if (page?.querySelector('[data-dialog-busy]')) kind = 'plain'
    // 半屏页必须连同外壳移动，只移动内页会露出一块空白的弹窗底色。
    const element = kind === 'sheet' ? dialog : (main ?? page ?? dialog)
    return { element, kind, key: dialog.getAttribute('aria-label') }
  }
  const home = document.querySelector('.home-page')
  const key = home?.dataset.backStep
  if (home?.hasAttribute('data-drawer'))
    return { element: home.querySelector('.home-sidebar'), key, kind: 'drawer' }
  const picker = home?.querySelector('[data-picker] .stage-wardrobe:not([inert])')
  if (picker) return { element: picker, kind: 'sheet', key }
  if (home?.hasAttribute('data-back-records'))
    return { element: home.querySelector('.home-stage'), kind: 'records', key }
  return { element: home ?? document.body, kind: 'plain', key }
}

function preview({ element, kind }, edge) {
  if (
    !element ||
    matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.hasAttribute('data-keyboard')
  )
    return null
  const direction = edge === 0 ? 1 : -1
  if (kind === 'records') {
    const detail = {}
    element.dispatchEvent(new CustomEvent('preview-records', { detail }))
    if (detail.render) return { limit: 0.9, render: detail.render }
    return null
  }
  if (kind === 'plain') return null
  const sheetStyle = kind === 'sheet' && getComputedStyle(element)
  const exitSide = sheetStyle && Number(sheetStyle.getPropertyValue('--look-exit'))
  const gap = exitSide && sheetStyle.getPropertyValue('--look-gap')
  const original = element.getAttribute('style')
  const shade = kind === 'drawer' ? document.querySelector('.mobile-shade') : null
  const child = kind === 'child' ? element.querySelector('.input-tool-child') : null
  const previous = child
    ? element.querySelector('.input-tool-root')
    : kind === 'settings'
      ? element.parentElement.querySelector('.settings-sidebar[hidden]')
      : null
  if (kind === 'settings' && !previous) return null
  const oldInert = previous?.inert
  if (previous) {
    previous.inert = true
    if (child) {
      previous.style.cssText =
        'display:block!important;position:absolute;inset:54px 0 0;pointer-events:none;overflow:hidden'
    } else {
      previous.style.cssText =
        'display:block!important;position:absolute;inset:0;pointer-events:none;animation:none'
      element.style.position = 'relative'
      element.style.background = 'var(--background)'
      element.style.overflow = 'hidden'
      element.style.boxShadow = '0 8px 28px #0003'
    }
  }
  element.style.transition = 'none'
  if (shade) shade.style.transition = 'none'
  function render(p) {
    if (kind === 'drawer') {
      element.style.transform = 'translateX(' + -100 * p + '%)'
      element.style.borderRadius = '0 ' + p * 28 + 'px ' + p * 28 + 'px 0'
      if (shade) shade.style.opacity = 1 - p
    } else if (kind === 'sheet') {
      // 悬浮面板与边缘之间还有安全区，完成时连同留白一起移出。
      if (exitSide) {
        element.style.transform = `translateX(calc(${exitSide * p} * (100% + ${gap})))`
      } else element.style.transform = 'translateY(' + 100 * p + '%)'
    } else if (child) {
      // 拖动期间保持前景不透明，避免两层文字交叠。仅在提交后的收尾阶段淡出。
      child.style.transform = 'translateX(' + direction * p * 34 + '%)'
      child.style.opacity = Math.min(1, (1 - p) / 0.38)
    } else {
      element.style.transform =
        'translateX(' + direction * p * 12 + '%) scale(' + (1 - 0.13 * p) + ')'
      element.style.borderRadius = p * 30 + 'px'
      // 设置子页有独立滚动图层，半透明合成会让两套文字交叠。
      element.style.opacity = kind === 'settings' ? Number(p < 1) : Math.min(1, (1 - p) / 0.2)
    }
  }
  function reset() {
    if (original === null) element.removeAttribute('style')
    else element.setAttribute('style', original)
    if (shade) {
      shade.style.removeProperty('transition')
      shade.style.removeProperty('opacity')
    }
    if (previous) {
      previous.style.cssText = ''
      previous.inert = previous.hidden && oldInert
    }
    if (child) {
      child.style.removeProperty('transform')
      child.style.removeProperty('opacity')
    }
  }
  const limit = { drawer: 0.6, sheet: 0.9, child: 0.55, settings: 0.78 }[kind]
  return { limit, render, reset }
}

/** @param {(enabled:boolean)=>Promise<unknown>} publish 仅在页面有可收起内容时拦截返回。 */
export function installPredictiveBack(publish) {
  let enabled, active, frame
  const root = document.documentElement
  function sync() {
    const next =
      root.hasAttribute('data-back-active') ||
      !!document.querySelector('dialog[open],:popover-open')
    if (next === enabled) return
    enabled = next
    void publish(next).catch(() => {})
  }
  const observer = new MutationObserver(sync)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['open', 'data-back-active']
  })
  document.addEventListener('toggle', sync, true)
  sync()
  function valid() {
    const next = destination()
    const from = active.from
    return from.element === next.element && from.key === next.key && from.kind === next.kind
  }
  function stop() {
    cancelAnimationFrame(frame)
    if (active?.from.kind === 'records' && !active.committed) active.motion?.render(0)
    active?.motion?.reset?.()
    active = null
  }
  function finish(commit) {
    if (!valid()) return stop()
    const { motion, from } = active
    if (commit) {
      active.committed = true
      const container = from.element?.closest('dialog') ?? from.element
      if (motion) container?.setAttribute('data-back-finishing', '')
      // 预览页仍由 hidden 控制。先让 React 提交目录，再恢复子页样式，避免旧页面回闪。
      if (motion && from.kind === 'settings') flushSync(() => window.androidBack())
      else window.androidBack()
      if (motion)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => container?.removeAttribute('data-back-finishing'))
        )
    }
    if (!commit) motion?.render(0)
    stop()
  }
  function settle(commit) {
    cancelAnimationFrame(frame)
    if (!valid()) return stop()
    const { motion, progress } = active
    active.ending = true
    if (!motion || (!commit && !progress)) return finish(commit)
    const start = performance.now()
    const end = commit ? 1 : 0
    function tick(now) {
      const t = Math.min(1, Math.max(0, (now - start) / (commit ? 135 : 165)))
      motion.render(end + (progress - end) * (1 - t) ** 3)
      if (t < 1) frame = requestAnimationFrame(tick)
      else finish(commit)
    }
    frame = requestAnimationFrame(tick)
  }
  window.androidGesture = (action, id, value) => {
    if (action === 'start') {
      if (active?.commit) finish(true)
      else stop()
      const from = destination()
      active = { id, from, motion: preview(from, value), progress: 0 }
    } else if (active?.id === id && !active.ending) {
      if (action === 'move') {
        if (!active.motion) return
        active.progress = active.motion.limit * (1 - (1 - value) ** 2)
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          if (valid()) active.motion.render(active.progress)
          else stop()
        })
      } else {
        active.commit = action === 'commit'
        settle(active.commit)
      }
    }
  }
  window.addEventListener('pagehide', stop)
  window.addEventListener('orientationchange', stop)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop()
  })
}
