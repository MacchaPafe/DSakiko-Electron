import { useEffect, useRef } from 'react'

/** @param {Function} expand 展开工具条。长按滑选不接管普通点击，释放在空白处仅收起菜单。 */
export function useStageShortcuts(expand) {
  const press = useRef(null)
  const suppress = useRef(false)
  function clear() {
    clearTimeout(press.current?.timer)
    press.current?.item?.removeAttribute('data-highlight')
    press.current = null
  }
  useEffect(() => clear, [])
  function start(e) {
    suppress.current = false
    if (
      e.pointerType === 'mouse' ||
      !e.isPrimary ||
      e.button !== 0 ||
      e.currentTarget.ariaExpanded === 'true'
    )
      return
    const button = e.currentTarget
    button.setPointerCapture(e.pointerId)
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY }
    press.current = p
    p.timer = setTimeout(() => {
      p.open = true
      expand(true)
    }, 320)
  }
  function move(e) {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    if (!p.open) {
      if (Math.hypot(p.x - e.clientX, p.y - e.clientY) > 12) {
        clear()
        suppress.current = true
      }
      return
    }
    p.item?.removeAttribute('data-highlight')
    p.item = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest('.stage-toolbar button:enabled')
    p.item?.setAttribute('data-highlight', '')
  }
  function finish(e) {
    const p = press.current
    if (!p || e.pointerId !== p.id) return
    if (p.open) {
      suppress.current = true
      if (e.type === 'pointerup' && p.item?.isConnected) p.item.click()
      expand(false)
    }
    clear()
  }
  return {
    onPointerDown: start,
    onPointerMove: move,
    onPointerUp: finish,
    onLostPointerCapture: finish,
    onPointerCancel: finish,
    onContextMenu: (e) => e.preventDefault(),
    onClickCapture: (e) => {
      if (suppress.current && e.detail) {
        e.stopPropagation()
        suppress.current = false
      }
    }
  }
}
