import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { optionalPlatform } from '../host/platform.js'
import { createHistoryMotion } from '../features/home/history-motion.js'
import { sheetStops, snapSheet } from './geometry.js'

const key = 'mobile.history'
function initial() {
  try {
    const saved = JSON.parse(optionalPlatform()?.preferences.device.getItem(key) ?? '0')
    if ([1, 2].includes(saved)) return saved
  } catch {
    /* 兼容禁用存储的浏览器。 */
  }
  return 0
}
/** @param {object} options 普通舞台、播放和台词引用。 @returns {object} 仅把手接管拖动，列表保留原生滚动。 */
export function useMobileSheet({
  active,
  stageElement,
  stage,
  reading,
  line,
  chatId,
  tab,
  toolsOpen,
  suspended
}) {
  const [snap, setSnap] = useState(() => (active ? initial() : null))
  if (active && snap === null) setSnap(initial())
  const [retained, setRetained] = useState(false)
  const [tracking, setTracking] = useState(false)
  const [crowded, setCrowded] = useState(false)
  const drag = useRef(null)
  const motion = useRef(null)
  const position = useRef(null)
  const viewportHeight = useRef(null)
  const wasDragged = useRef(false)
  const target = suspended ? 0 : (snap ?? 0)
  const present = active && (tracking || target > 0 || retained) && !suspended
  const full = active && !suspended && (snap === 2 || (snap === 1 && crowded))
  if (active && !suspended && (tracking || target > 0) && !retained) setRetained(true)
  if ((!active || suspended) && retained) setRetained(false)
  if (!active && tracking) setTracking(false)
  function choose(value) {
    setSnap(value)
    try {
      optionalPlatform()?.preferences.device.setItem(key, JSON.stringify(value))
    } catch {
      /* 只影响下次打开。 */
    }
  }
  useLayoutEffect(() => {
    if (!active) {
      position.current = null
      viewportHeight.current = null
      drag.current = null
      return
    }
    const root = stageElement.current
    const bottom = root.querySelector('.home-bottom')
    const panel = root.querySelector('.history-panel')
    const canvas = root.querySelector('.home-canvas')
    const grip = root.querySelector('.mobile-grip')
    const toolbar = root.querySelector('.stage-toolbar')
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let flight, frame, stops, dimensions, lastProgress
    function render(height) {
      const [low, half, high] = stops
      const h = Math.max(low, Math.min(high, height))
      position.current = h
      const p = Math.min(1, (h - low) / Math.max(1, half - low))
      const extra = half === high ? p : Math.max(0, (h - half) / (high - half))
      // 高频变量只交给使用它们的元素，避免整棵消息列表逐帧继承新的镜头参数。
      grip?.style.setProperty('--sheet-height', h + 'px')
      toolbar?.style.setProperty('--sheet-height', h + 'px')
      if (lastProgress !== p)
        canvas.style.setProperty('--camera-scale', String(1 - p * (high < 570 ? 0.29 : 0.16)))
      if (panel) {
        panel.style.setProperty('--sheet-full', String(extra))
        // 先按半屏排版，裁切显露底板。跨过半屏后才增加阅读区域高度。
        panel.style.height = Math.max(half, h) + 'px'
        panel.style.clipPath =
          'inset(' +
          Math.max(0, half - h) +
          'px 0 0 round ' +
          (1 - extra) * 20 +
          'px ' +
          (1 - extra) * 20 +
          'px 0 0)'
        panel.style.opacity = String(Math.min(1, p * 2))
        if (lastProgress !== p) flight?.render(p)
      }
      lastProgress = p
      stage.current?.setObscured(!tracking && !suspended && h === high && target !== 0)
    }
    function measure() {
      const height = root.clientHeight
      const next = [height, root.clientWidth, bottom.offsetHeight, composer?.offsetHeight].join('/')
      if (next === dimensions) return
      dimensions = next
      cancelAnimationFrame(frame)
      flight?.clear()
      lastProgress = undefined
      // 输入法本身会逐帧改变可见高度。沿用当前档位立即重排，避免反复从旧高度启动回弹。
      const resizing = viewportHeight.current !== height
      viewportHeight.current = height
      const controls = bottom.querySelector(':scope > :not(.home-subtitle)')
      const footer = controls
        ? height - bottom.offsetTop - controls.offsetTop
        : height - bottom.offsetTop
      stops = sheetStops(height, Math.max(0, footer))
      const [low, half, high] = stops
      setCrowded(half === high)
      root.style.setProperty('--sheet-footer', footer + 'px')
      if (panel) {
        panel.style.height = half + 'px'
        flight = createHistoryMotion(root, {
          mobile: true,
          reduced,
          key: tab === 'history' && reading.current?.chatId !== chatId ? line : null
        })
      }
      const end = stops[target]
      const from = position.current ?? end
      let previous
      let elapsed = 0
      const released = wasDragged.current && !stops.includes(from)
      function tick(now) {
        // 记录首次绘制偶尔跨过多帧，避免一次追赶过长的距离。拖动本身直接跟手。
        if (previous !== undefined) elapsed += Math.min(32, now - previous)
        previous = now
        const t = Math.min(1, elapsed / 280)
        const eased = released ? 1 - (1 - t) ** 3 : t * t * (3 - 2 * t)
        render(t === 1 ? end : from + (end - from) * eased)
        if (t < 1) frame = requestAnimationFrame(tick)
        else if (!target) setRetained(false)
      }
      if (tracking) {
        render(drag.current?.height ?? from)
        return
      }
      if (resizing || !present || reduced || from === end || (target === 0 && from <= low)) {
        render(end)
        // 点按松手后 click 才会选定档位，保留刚排版好的列表到下一帧。
        if (!target && present) frame = requestAnimationFrame(() => setRetained(false))
      } else {
        render(from)
        frame = requestAnimationFrame(tick)
      }
    }
    motion.current = {
      dragTo(height) {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => render(height))
      },
      get stops() {
        return stops
      }
    }
    // 返回预览共用拖动用的三个停靠点，未完成前不写入档位或历史记录。
    function preview(event) {
      if (!target || tracking || suspended || !panel) return
      const original = target
      const initial = stops[original]
      const destination = stops[original - 1]
      event.detail.render = (progress) => {
        if (motion.current !== currentMotion) return
        cancelAnimationFrame(frame)
        render(initial + (destination - initial) * progress)
      }
    }
    const currentMotion = motion.current
    root.addEventListener('preview-records', preview)
    const composer = root.querySelector('.home-composer-group')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(bottom)
    if (composer) observer.observe(composer)
    return () => {
      root.removeEventListener('preview-records', preview)
      observer.disconnect()
      cancelAnimationFrame(frame)
      flight?.clear()
      canvas.style.removeProperty('--camera-scale')
      toolbar?.style.removeProperty('--sheet-height')
      panel?.style.removeProperty('clip-path')
      motion.current = null
    }
  }, [
    active,
    present,
    tracking,
    stageElement,
    stage,
    reading,
    tab,
    line,
    chatId,
    toolsOpen,
    target,
    suspended
  ])
  useEffect(() => {
    if (!active) return
    const controller = stage.current
    if (full && position.current === stageElement.current.clientHeight && !tracking)
      controller.setObscured(true)
    return () => controller.setObscured(false)
  }, [active, full, tracking, stage, stageElement])
  function start(event) {
    if (event.button !== 0 || !event.isPrimary) return
    // 拖把手时保持编辑焦点，避免浏览器先将输入法收起再重算停靠点。
    if (document.activeElement?.matches('.home-composer textarea')) event.preventDefault()
    wasDragged.current = false
    drag.current = {
      y: event.clientY,
      origin: position.current,
      time: event.timeStamp,
      id: event.pointerId
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    // 趁手指刚按住把手就准备列表，第一段拖动无需等待消息和头像挂载。
    if (!snap) setTracking(true)
  }
  function move(event) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    const delta = start.y - event.clientY
    if (Math.abs(delta) < 5 && !wasDragged.current) return
    if (!wasDragged.current && snap) setTracking(true)
    wasDragged.current = true
    start.height = start.origin + delta
    motion.current?.dragTo(start.height)
  }
  function finish(event) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    drag.current = null
    setTracking(false)
    if (!wasDragged.current || event.type !== 'pointerup') return
    const delta = start.y - event.clientY
    choose(
      snapSheet(
        full ? 2 : snap,
        delta,
        delta / Math.max(1, event.timeStamp - start.time),
        motion.current.stops
      )
    )
  }
  function click(event) {
    if (event.detail && wasDragged.current) return
    choose(full ? 0 : snap + 1)
  }
  const handle = {
    onPointerDown: start,
    onPointerMove: move,
    onPointerUp: finish,
    onLostPointerCapture: finish,
    onPointerCancel: finish,
    onClick: click,
    'aria-label': full ? '返回舞台' : snap ? '展开全部记录' : '展开聊天记录'
  }
  return { snap, full, present, choose, handle }
}
