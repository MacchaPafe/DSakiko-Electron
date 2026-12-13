import { useModalDialog } from '../../components/ui/use-modal-dialog.js'
import { useState } from 'react'
import { Button } from '../../components/ui/button.jsx'

/** @param {{chat: object, onCancel: () => void, onConfirm: () => Promise<boolean>}} props 待删除的正式聊天。 @returns {import('react').ReactElement} 原生模态框负责焦点限制与 Escape；失败保留确认界面。 */
export function DeleteDialog({ chat, current = chat, problem, onCancel, onConfirm }) {
  const dialog = useModalDialog(cancel)
  const [pending, setPending] = useState(false)
  const [basis, setBasis] = useState(chat)
  const changed = current.revision !== basis.revision
  async function confirm() {
    if (pending) return
    setPending(true)
    if (changed) {
      setBasis(current)
      setPending(false)
      return
    }
    const done = await onConfirm(basis)
    if (!done) setPending(false)
  }
  function cancel() {
    if (pending) return
    onCancel()
  }
  return (
    <dialog {...dialog} className="home-delete" aria-labelledby="delete-title">
      <h2 id="delete-title">删除这段对话？</h2>
      <p>{current.title || '未命名对话'}</p>
      {changed && (
        <p role="alert">
          聊天已更新，当前共 {current.turnCount} 轮。{current.lastReply}
        </p>
      )}
      {!changed && problem && <p role="alert">{problem}</p>}
      <div>
        <Button autoFocus variant="outline" disabled={pending} onClick={cancel}>
          取消
        </Button>
        <Button variant="destructive" disabled={pending} onClick={confirm}>
          {pending ? '正在删除…' : changed ? '查看更新后的确认' : '删除'}
        </Button>
      </div>
    </dialog>
  )
}
