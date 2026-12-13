import { useLayoutEffect, useRef } from 'react'

/**
 * 使用原生焦点约束。React 卸载前关闭对话框，让浏览器有机会还原触发点焦点。
 * @param {()=>void} cancel 由所属页面决定是否允许取消。
 * @returns {{ref:import('react').RefObject<HTMLDialogElement|null>,onCancel:(event:import('react').SyntheticEvent)=>void}} 绑定到唯一的 dialog 元素。
 */
export function useModalDialog(cancel) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  function onCancel(event) {
    // 取消文件选择也会冒泡到外层对话框，不能把它当成 Escape。
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    cancel()
  }
  return { ref, onCancel }
}
