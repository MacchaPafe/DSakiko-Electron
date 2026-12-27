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
      origin.current = event.clientY
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerCancel() {
      origin.current = undefined
    },
    onPointerUp(event) {
      if (
        origin.current !== undefined &&
        event.currentTarget.hasPointerCapture(event.pointerId) &&
        event.clientY - origin.current > 54
      )
        dismiss()
      origin.current = undefined
    }
  }
}
