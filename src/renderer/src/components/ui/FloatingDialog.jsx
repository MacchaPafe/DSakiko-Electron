import { useModalDialog } from './use-modal-dialog.js'
import './floating-dialog.css'

/**
 * @param {{label: string, className?: string, onClose: () => void, children: import('react').ReactNode}} props 对话框名称、内容与关闭回调。
 * @returns {import('react').ReactElement} 与设置同样的浮层外壳，原生对话框管理焦点和层级。
 */
export function FloatingDialog({ label, className = '', onClose, children }) {
  const dialog = useModalDialog(onClose)
  return (
    <dialog className={'floating-dialog ' + className} aria-label={label} {...dialog}>
      {children}
    </dialog>
  )
}
