import { useEffect, useRef } from 'react'
import { useFrameOptions } from './frame-options.js'

function reading(count, elapsed, showTime) {
  const fps = Math.round((count * 1000) / elapsed) + ' FPS'
  if (!showTime || !count) return fps
  return fps + ' · ' + (elapsed / count).toFixed(1) + ' ms'
}

/** @returns {import('../runtime.js').RunningExperiment} 计时器和绘制监听随组件卸载释放。 */
export function start() {
  function FrameMeter({ stage }) {
    const label = useRef(null)
    const { position, interval, showTime } = useFrameOptions()
    useEffect(() => {
      let frame
      let start
      let renderer
      let stageFrames = 0
      let pageFrames = 0
      function countDraw() {
        // 多个角色共用主画布，剪影和模型测量也会触发离屏绘制。
        if (renderer.renderingToScreen) stageFrames++
      }
      function reset(now) {
        start = now
        stageFrames = 0
        pageFrames = 0
      }
      function sample(now) {
        const current = stage.current?.actors[0].surface?.app.renderer
        if (start === undefined || current !== renderer) {
          renderer?.off('postrender', countDraw)
          renderer = current
          renderer?.on('postrender', countDraw)
          reset(now)
        } else {
          pageFrames++
        }
        const elapsed = now - start
        if (elapsed >= interval) {
          const stageRate = reading(stageFrames, elapsed, showTime)
          const pageRate = reading(pageFrames, elapsed, showTime)
          label.current.textContent = `舞台 ${stageRate}\n页面 ${pageRate}`
          reset(now)
        }
        frame = requestAnimationFrame(sample)
      }
      frame = requestAnimationFrame(sample)
      return () => {
        cancelAnimationFrame(frame)
        renderer?.off('postrender', countDraw)
      }
    }, [stage, interval, showTime])
    return (
      <span ref={label} className="lab-frame-meter" data-position={position} aria-label="舞台帧率">
        测量中…
      </span>
    )
  }
  return { Overlay: FrameMeter, dispose() {} }
}
