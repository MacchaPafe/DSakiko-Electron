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
      {records.pending.map((p) => (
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
