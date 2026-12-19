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
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    let flight, frame, stops
    function render(height) {
      const [low, half, high] = stops
      const h = Math.max(low, Math.min(high, height))
      position.current = h
      const p = Math.min(1, (h - low) / Math.max(1, half - low))
      const extra = half === high ? p : Math.max(0, (h - half) / (high - half))
      root.style.setProperty('--sheet-height', h + 'px')
      root.style.setProperty('--sheet-progress', String(p))
      root.style.setProperty('--sheet-full', String(extra))
      root.style.setProperty('--camera-scale', String(1 - p * (high < 570 ? 0.29 : 0.16)))
      if (panel) {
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
        flight?.render(p)
      }
      stage.current?.setObscured(!tracking && !suspended && h === high && target !== 0)
    }
    function measure() {
      cancelAnimationFrame(frame)
      flight?.clear()
      const height = root.clientHeight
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
      const begin = performance.now()
      function tick(now) {
        const t = Math.max(0, Math.min(1, (now - begin) / 280))
        render(t === 1 ? end : from + (end - from) * (1 - (1 - t) ** 3))
        if (t < 1) frame = requestAnimationFrame(tick)
        else if (!target) setRetained(false)
      }
      if (tracking) {
        render(drag.current?.height ?? from)
        return
      }
      if (resizing || !present || reduced || from === end || (target === 0 && from <= low)) {
        render(end)
        if (!target) setRetained(false)
      } else tick(begin)
    }
    motion.current = {
      render,
      get stops() {
        return stops
      }
    }
    measure()
    // 首次回调时小剧场的操作栏可能刚挂载，必须按实际高度再测量。
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(bottom)
    const composer = root.querySelector('.home-composer-group')
    if (composer) observer.observe(composer)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      flight?.clear()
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
  }
  function move(event) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    const delta = start.y - event.clientY
    if (Math.abs(delta) < 5 && !wasDragged.current) return
    wasDragged.current = true
    start.height = start.origin + delta
    setTracking(true)
    motion.current?.render(start.height)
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
