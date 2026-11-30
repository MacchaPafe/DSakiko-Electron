import { useLayoutEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'

/** @param {{count: number}} props 当前对话待触发的提醒数。 @returns {import('react').ReactElement} 带角标的铃铛。 */
export function ReminderBell({ count }) {
  return (
    <span className="reminder-bell" aria-hidden="true">
      <Bell />
      <b>{count}</b>
    </span>
  )
}

function Instruction({ text }) {
  const preview = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const node = preview.current
    function measure() {
      if (node.clientWidth && !expanded)
        setOverflows(node.scrollWidth > node.clientWidth || text.includes('\n'))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [expanded, text])
  return (
    <div className="reminder-instruction">
      <p ref={preview} data-expanded={expanded}>
        {text}
      </p>
      {overflows && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开'}
        </button>
      )}
    </div>
  )
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const settled = {
  delivered: '这条提醒已经触发。',
  expired: '这条提醒已经过期。',
  already_cancelled: '这条提醒已经删除。',
  disabled: '这条提醒已停用。',
  not_found: '找不到这条提醒。'
}

/** @param {{items: import('../../../../shared/contracts/conversation.js').Reminder[], chatId: string, client: import('../../backend/client.js').BackendClient}} props 当前对话的待提醒。 @returns {import('react').ReactElement} 共用的提醒列表和行内删除确认。 */
export function ReminderList({ items, chatId, client }) {
  const [confirmId, setConfirmId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  function confirm(id) {
    setMessage('')
    setConfirmId(id)
  }
  async function remove() {
    setBusy(true)
    setMessage('')
    try {
      const result = await client.conversations.cancelReminder(chatId, confirmId)
      setMessage(settled[result.status] ?? '')
      setConfirmId(null)
    } catch (error) {
      setMessage('删除失败，请重试。' + error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="reminder-list">
      {!items.length && <p className="home-empty">当前对话没有待提醒的内容。</p>}
      {items.map((item) => (
        <article className="reminder-row" key={item.id}>
          <time dateTime={item.dueAt}>{timeFormat.format(new Date(item.dueAt))}</time>
          <div className="reminder-heading">
            <strong>{item.title || item.instruction}</strong>
            {confirmId !== item.id && (
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(item.id)}>
                删除
              </Button>
            )}
          </div>
          {item.title && <Instruction text={item.instruction} />}
          {confirmId === item.id && (
            <div className="reminder-confirm">
              <Button size="xs" variant="outline" disabled={busy} onClick={remove}>
                {busy ? '正在删除…' : '确认删除'}
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(null)}>
                保留
              </Button>
            </div>
          )}
        </article>
      ))}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
