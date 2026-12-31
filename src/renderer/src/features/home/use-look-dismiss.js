import { useLayoutEffect, useRef } from 'react'

/** @param {object} ref 舞台主动收起时使用，卸载、断线、跳转管理页均不提交。 @param {Function} dismiss 提交已就绪的选择或关闭。 */
export function useLookDismiss(ref, dismiss) {
  useLayoutEffect(() => {
    if (!ref) return
    ref.current = dismiss
    return () => {
      ref.current = null
    }
  })
  const origin = useRef()
  return {
    onPointerDown(event) {
      if (!ref || !event.isPrimary || event.target.closest('button')) return
      const panel = event.currentTarget.closest('.stage-wardrobe')
      const side = Number(getComputedStyle(panel).getPropertyValue('--look-exit'))
      origin.current = { side, start: side ? event.clientX : event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerCancel() {
      origin.current = undefined
    },
    onPointerUp(event) {
      if (origin.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
        const { side, start } = origin.current
        const distance = side ? (event.clientX - start) * side : event.clientY - start
        if (distance > 54) dismiss()
      }
      origin.current = undefined
    }
  }
}
