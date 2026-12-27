import { useSyncExternalStore } from 'react'
import { platformHost } from '../host/platform.js'

/** @returns {import('react').ReactElement} 仅在需要核对或取回草稿时显示。 */
export function OfflineStatus() {
  const host = platformHost(),
    history = host.offline.history
  const records = useSyncExternalStore(history.subscribe, history.current)
  return (
    <div className="phone-copies">
      {host.computer.offline && records.time > 0 && (
        <small>上次同步 {new Date(records.time).toLocaleString()}</small>
      )}
      {host.computer.legacy && <small>更新电脑端后可继续同步和核对发送状态。</small>}
      {records.error && <button onClick={history.retry}>{records.error} · 重试</button>}
      {records.notice && <button onClick={history.dismiss}>{records.notice} ×</button>}
      {records.pending
        .filter((row) => !row.offline)
        .map((p) => (
          <button key={p.requestId} onClick={history.check}>
            {p.status === 'absent'
              ? '上一条消息未发出，请重新发送'
              : '上一条消息不确定是否发出 · 点此检查'}
            <small>{p.draft?.slice(0, 32)}</small>
          </button>
        ))}
      {records.saved.map((d, i) => (
        <div key={i}>
          <p>
            {d.title} · 未发送
            <br />
            {d.text}
          </p>
          <button onClick={() => history.append(i)}>加入当前草稿</button>
          <button onClick={() => history.discard(i)}>丢弃</button>
        </div>
      ))}
    </div>
  )
}

/** @param {{chatId:string,collapsed?:boolean,open?:Function}} props 同一会话只有一个临时消息。 */
export function PendingText({ chatId, collapsed, open }) {
  const { offline, computer } = platformHost()
  const history = offline.history
  const data = useSyncExternalStore(history.subscribe, history.current)
  const row = data.pending.find((item) => item.offline && item.chatId === chatId)
  if (!row) return null
  const { status, requestId } = row
  const queued = status === 'queued'
  const checking = status === 'unknown'
  const attention = !queued && !checking
  if (collapsed)
    return attention ? (
      <button className="pending-entry" onClick={open}>
        消息未发送 〉
      </button>
    ) : null
  const labels = {
    queued: '正在发送',
    unknown: '正在确认',
    paused: '未发送',
    absent: '尚未查到回执',
    conflict: '对话已更新，消息未发送',
    rejected: '未发送'
  }
  return (
    <div className="pending-text" role="status">
      <p>{row.draft}</p>
      {attention ? <b>❗</b> : <span className="stage-spinner" />}
      {labels[status]}
      {checking && <button onClick={history.check}>检查发送状态</button>}
      {attention && (
        <button disabled={computer.offline} onClick={() => history.resend(requestId)}>
          {status === 'paused' ? '发送' : '重新发送'}
        </button>
      )}
      {!checking && status !== 'absent' && (
        <button onClick={() => history.cancel(requestId)}>{queued ? '取消' : '收回草稿'}</button>
      )}
    </div>
  )
}
