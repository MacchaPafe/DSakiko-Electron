import { useLayoutEffect, useId, useRef } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { usePopoverAbove } from '../../components/ui/use-command-palette.js'

/**
 * @param {{anchor: import('react').RefObject<HTMLElement>, intent: {option: import('./chat-commands.js').ChatCommand, error?: string}|null, pending: boolean, onConfirm: () => void, onCancel: () => void, onDismiss: () => void}} props 已锁定对话和轮数的清空请求。
 * @returns {import('react').ReactElement} 输入框上方的清空确认面板。
 */
export function ClearChatConfirmation({
  anchor,
  intent,
  pending,
  changed,
  onConfirm,
  onCancel,
  onDismiss
}) {
  const popover = useRef(null)
  const confirm = useRef(null)
  const title = useId()
  const details = useId()
  const open = Boolean(intent)
  usePopoverAbove(popover, anchor, open)
  useLayoutEffect(() => {
    if (open) confirm.current?.focus()
  }, [open])

  function handleKeyDown(event) {
    // 从命令栏转移焦点后，长按打开确认框的回车不会继续触发清空。
    if (event.key === 'Enter' && event.repeat) event.preventDefault()
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onCancel()
  }
  function syncVisibility(event) {
    if (open && event.newState === 'closed') onDismiss()
  }

  return (
    <section
      ref={popover}
      popover="manual"
      className="command-confirmation"
      role="alertdialog"
      aria-labelledby={title}
      aria-describedby={details}
      data-chat-command-escape
      onKeyDown={handleKeyDown}
      onToggle={syncVisibility}
    >
      {intent && (
        <>
          <h2 id={title}>清空当前对话？</h2>
          <p id={details}>
            将清空「{intent.option.confirm.title}」的 {intent.option.confirm.count}{' '}
            轮聊天历史及摘要。对话设置和已创建的提醒会保留。
          </p>
          {intent.error && <p role="alert">{intent.error}</p>}
          <div className="command-confirmation-actions">
            <Button size="sm" variant="outline" disabled={pending} onClick={onCancel}>
              取消
            </Button>
            <Button
              ref={confirm}
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={onConfirm}
            >
              {pending ? '正在清空…' : changed ? '查看更新后的范围' : '清空对话'}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
