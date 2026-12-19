import { useLayoutEffect, useRef, useState } from 'react'
import { createHistoryMotion } from './history-motion.js'

/** @param {object} options 舞台、记录状态、会话与当前台词引用。 @returns {boolean} 关闭动画结束才卸载记录，反向时复用当前画面。 */
export function useHistoryMotion({ stageElement, open, story, tab, reading, line, chatId }) {
  const [retained, setRetained] = useState(false)
  const progress = useRef(0)
  const present = !story && (open || retained)
  if (story && retained) setRetained(false)
  if (!story && open && !retained) setRetained(true)
  useLayoutEffect(() => {
    if (!present) {
      progress.current = 0
      return
    }
    const stage = stageElement.current
    const panel = stage.querySelector('.history-panel')
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const end = open ? 1 : 0
    const start = progress.current
    const duration = 680 * Math.abs(end - start)
    const begin = performance.now()
    let frame
    let motion
    function measure() {
      motion?.clear()
      const readingOld = reading.current?.chatId === chatId
      const key = tab === 'history' && !readingOld ? line : null
      motion = createHistoryMotion(stage, { key, reduced: media.matches })
      motion.render(progress.current)
    }
    function tick(now) {
      const time =
        media.matches || !duration ? 1 : Math.max(0, Math.min(1, (now - begin) / duration))
      const t = time * time * (3 - 2 * time)
      progress.current = start + (end - start) * t
      motion.render(progress.current)
      if (time < 1) frame = requestAnimationFrame(tick)
      else if (!open) setRetained(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    observer.observe(panel)
    observer.observe(stage.querySelector('.home-bottom'))
    media.addEventListener('change', measure)
    tick(begin)
    return () => {
      observer.disconnect()
      media.removeEventListener('change', measure)
      cancelAnimationFrame(frame)
      motion.clear()
    }
  }, [present, open, stageElement, tab, line, chatId, reading])
  return present
}
