import { useMemo, useState, useSyncExternalStore, useEffect } from 'react'
import { chatComplete } from './chat-downloads.js'
import { ChevronLeft, CloudCheck, RefreshCw, ChevronRight, CloudDownload } from 'lucide-react'
import { platformHost } from '../host/platform.js'
import { formatBytes } from '../features/setup/presentation.js'
import { Button } from '../components/ui/button.jsx'
import { Choice } from '../components/ui/Choice.jsx'
import '../features/settings/storage.css'
import './offline.css'

function DownloadStatus({ task, controls, offline }) {
  const { phase, done, total, paused, error, mode, id } = task
  const label = mode === 'voice' ? '含语音' : '完整'
  let message
  if (phase === 'history') message = '正在计算需要下载的内容…'
  if (phase === 'estimate') message = '正在计算下载大小 · ' + done + ' / ' + total
  if (phase === 'confirm')
    message =
      label + ' · 预计需要下载 ' + formatBytes(task.size) + '（手机里已有的文件不会重复下载）。'
  if (phase === 'download')
    message = (paused ? '已暂停' : '正在下载') + ' · ' + done + ' / ' + total + ' 项资源'
  if (phase === 'saving') message = '正在保存…'
  if (phase === 'error') message = error
  return (
    <div className="offline-confirm">
      <p role="status">{message}</p>
      {total > 0 && (phase === 'download' || phase === 'estimate') && (
        <progress aria-label={message} value={done} max={total} />
      )}
      {phase !== 'saving' && (
        <div>
          <Button variant="ghost" size="sm" onClick={controls.cancel}>
            {phase === 'error' ? '关闭' : '取消'}
          </Button>
          {phase === 'confirm' && (
            <Button size="sm" disabled={offline} onClick={controls.start}>
              确认下载
            </Button>
          )}
          {phase === 'download' && (
            <Button size="sm" onClick={controls.pause}>
              {paused ? '继续' : '暂停'}
            </Button>
          )}
          {phase === 'error' && !offline && (
            <Button size="sm" onClick={() => controls.estimate(id, mode)}>
              重试
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

const budgets = [256, 512, 1000, 2000].map((mb) => ({
  value: String(mb * 1e6),
  label: formatBytes(mb * 1e6, 0)
}))

function complete(role, index) {
  return (
    role.outfits.every((o) => index.models.some((m) => m.key === o.key)) &&
    [...role.backgrounds, ...role.avatars.map((a) => a.id)].every((id) =>
      index.images.some((i) => i.id === id)
    )
  )
}

/** @param {{offline?:boolean,chat?:object,roleId?:string,onClose?:Function}} props 离线时仍可取消固定和清理。 @returns {import('react').ReactElement} */
export function StageStorage({ offline = false, chat, roleId, onClose }) {
  const store = platformHost().offline
  const { index, busy, status, problem, staged, missing, legacy, download } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot
  )
  const [pending, setPending] = useState(null)
  const copy = useSyncExternalStore(store.history.subscribe, store.history.current)
  const overview = !roleId && !chat
  // 文本投影和资源文件独立保存。文字计入总量和离线保存，不占用资源缓存额度。
  const history = useMemo(() => {
    const result = { automatic: 0, manual: 0, count: 0 }
    if (overview) {
      const encoder = new TextEncoder()
      for (const item of copy.chats) {
        const size = encoder.encode(JSON.stringify(item)).byteLength
        if (copy.pins?.[item.id]) result.manual += size
        else {
          result.automatic += size
          result.count++
        }
      }
    }
    return result
  }, [overview, copy.chats, copy.pins])
  const ready = useMemo(
    () =>
      new Set(
        copy.chats
          .filter(
            (item) =>
              !roleId &&
              (!chat || chat.id === item.id) &&
              copy.pins?.[item.id] &&
              chatComplete(index, item, copy.pins[item.id])
          )
          .map((c) => c.id)
      ),
    [index, copy.chats, copy.pins, roleId, chat]
  )
  const blocked = busy || !!download
  const [extras, setExtras] = useState(0)
  useEffect(
    () =>
      store.auxiliary.subscribe(() =>
        store.auxiliary
          .overview()
          .then((s) => setExtras(s.usedBytes))
          .catch(() => {})
      ),
    [store]
  )
  const { automatic, manual } = useMemo(() => store.stats(index), [store, index])
  const resources = automatic + extras + staged
  const saved = manual + history.manual
  const total = resources + history.automatic + saved
  const missingRoles = index.pins.filter((id) => !index.roles.some((r) => r.id === id))
  const roles = [
    ...index.roles,
    ...missingRoles.map((id) => ({
      id,
      name: '电脑端已移除',
      outfits: [],
      backgrounds: [],
      avatars: []
    }))
  ]
  async function ask(role) {
    setPending(null)
    if (index.pins.includes(role.id)) {
      setPending({
        role,
        description: '取消后，该角色的缓存将在空间不足时自动清理。',
        label: '取消离线保存'
      })
      return
    }
    const size = await store.estimate(role.id)
    if (size != null)
      setPending({
        role,
        active: true,
        description:
          role.name + ' · 预计需要下载 ' + formatBytes(size) + '（包含已安装服装和关联背景）。',
        label: '确认下载'
      })
  }
  async function pinChat(id, mode) {
    setPending(null)
    if (mode) {
      if (!offline && !legacy) return store.downloads.estimate(id, mode)
      return
    }
    await store.history.pin(id, null)
    await store.media()
  }
  function chatOption(chat) {
    const mode = copy.pins?.[chat.id]
    return (
      <article key={chat.id} className="settings-card settings-stack">
        <h4>{chat.title}</h4>
        <p>
          {chat.rows ? chat.rows.length + ' 条本机记录' : '未离线缓存'}
          {chat.truncated && ' · 部分历史'}
          {mode && (ready.has(chat.id) ? ' · 已离线保存' : ' · 待补齐')}
        </p>
        <Choice
          label={chat.title + ' 离线范围'}
          segmented
          value={mode ?? 'standard'}
          options={[
            { label: '自动', value: 'standard' },
            { label: '完整', value: 'text' },
            { label: '含语音', value: 'voice' }
          ]}
          disabled={blocked || offline || legacy}
          onChange={(value) => pinChat(chat.id, value === 'standard' ? null : value)}
        />
        {mode && (offline || legacy) && (
          <Button
            size="sm"
            variant="outline"
            disabled={blocked}
            onClick={() => pinChat(chat.id, null)}
          >
            取消离线保存
          </Button>
        )}
        {download?.id === chat.id && (
          <DownloadStatus task={download} controls={store.downloads} offline={offline || legacy} />
        )}
        {mode && !ready.has(chat.id) && !blocked && !offline && !legacy && (
          <Button variant="outline" size="sm" onClick={() => pinChat(chat.id, mode)}>
            补齐下载
          </Button>
        )}
      </article>
    )
  }
  function confirm() {
    if (pending.history) void store.history.clear().then(store.media)
    else if (pending.role) void store.pin(pending.role.id, !!pending.active)
    else void store.configure(pending.limit ?? index.limit, pending.clear)
    setPending(null)
  }
  function confirmation() {
    return (
      <div className="offline-confirm" role="group" aria-label="确认本机操作">
        <p>{pending.description}</p>
        <div>
          <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
            返回
          </Button>
          <Button size="sm" disabled={blocked} onClick={confirm}>
            {pending.label}
          </Button>
        </div>
      </div>
    )
  }
  function changeLimit(value) {
    const limit = Number(value)
    if (limit >= automatic) void store.configure(limit)
    else
      setPending({
        limit,
        label: '调整上限',
        description: '将优先清理较久未用的缓存，保留已离线保存的内容和当前舞台。'
      })
  }
  function clear() {
    setPending({
      clear: true,
      label: '清理自动缓存',
      description:
        '清理自动缓存的模型、图片和语音以释放空间。已离线保存的内容和电脑上的数据不会受影响。'
    })
  }
  function clearHistory() {
    setPending({
      history: true,
      label: '清理聊天记录',
      description: '清理自动缓存的聊天记录，已离线保存的对话和电脑数据不受影响，重连后可重新同步。'
    })
  }
  function item(role) {
    const fixed = index.pins.includes(role.id)
    const count = role.outfits.filter((o) => index.models.some((m) => m.key === o.key)).length
    const ok = fixed && !missingRoles.includes(role.id) && complete(role, index)
    let message =
      count + ' / ' + role.outfits.length + ' 套服装 · ' + role.backgrounds.length + ' 张关联背景'
    if (fixed) message += ok ? ' · 已离线保存' : ' · 待补齐'
    return (
      <article className="settings-card" key={role.id}>
        <div className="settings-switch-row">
          <div className="settings-switch-copy">
            <h4>{role.name}</h4>
            <p>{message}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={blocked || ((offline || legacy) && !fixed)}
            onClick={() => ask(role)}
          >
            {fixed ? <CloudCheck size={15} /> : <CloudDownload size={15} />}
            {fixed ? '取消离线保存' : '离线保存'}
          </Button>
        </div>
        {pending?.role?.id === role.id && confirmation()}
      </article>
    )
  }
  const fixedRoles = roles.filter((r) => index.pins.includes(r.id))
  const savedChats = copy.chats.filter((c) => copy.pins?.[c.id] || download?.id === c.id)
  if (roleId) {
    const role = roles.find((r) => r.id === roleId)
    return (
      <section className="role-card stage-storage offline-role">
        <h3>离线保存</h3>
        <p>离线保存该角色的服装与背景，无网时也能随时查看。</p>
        {role ? item(role) : <p>正在等待电脑同步角色目录。</p>}
        {problem && <p role="alert">{problem}</p>}
      </section>
    )
  }
  if (chat) {
    const selected = copy.chats.find((c) => c.id === chat.id) ?? chat
    return (
      <div className="storage-page cache-settings stage-storage">
        <header>
          <Button size="icon" variant="ghost" aria-label="返回对话列表" onClick={onClose}>
            <ChevronLeft />
          </Button>
          <h2>会话离线保存</h2>
        </header>
        <section>
          {chatOption(selected)}
          <p>离线保存这段对话的全部内容，无网时也能回看；取消后仅清理手机缓存，不影响电脑数据。</p>
          {(offline || legacy) && <p>连接到支持离线保存的电脑后可下载。</p>}
          {(copy.error || problem) && <p role="alert">{copy.error || problem}</p>}
          {download && download.id !== chat.id && (
            <DownloadStatus
              task={download}
              controls={store.downloads}
              offline={offline || legacy}
            />
          )}
        </section>
      </div>
    )
  }
  return (
    <div className="storage-page stage-storage">
      <section className="stage-overview">
        <div className="storage-summary">
          <div>
            <p>{platformHost().computer.name} · 本机占用（估算）</p>
            <strong>{formatBytes(total)}</strong>
          </div>
          {!offline && !legacy && (
            <Button size="sm" variant="ghost" disabled={blocked} onClick={store.retry}>
              <RefreshCw size={15} />
              {problem ? '重试' : '同步'}
            </Button>
          )}
        </div>
        <div className="stage-usage">
          <span>资源缓存</span>
          <span>
            {formatBytes(resources)} / {formatBytes(index.limit)}
          </span>
        </div>
        <div className="storage-meter" aria-hidden="true">
          <span style={{ width: Math.min(100, (resources * 100) / index.limit) + '%' }} />
        </div>
        <div className="stage-usage">
          <span>离线保存</span>
          <span>{formatBytes(saved)}</span>
        </div>
        {!download && status && <p role="status">{status}</p>}
        {missing > 0 && <p>有 {missing} 项文件不完整，请联网重新同步。</p>}
        {problem && (
          <p role="alert" className="settings-error">
            {problem}
          </p>
        )}
      </section>
      <section>
        <h3>自动缓存</h3>
        <div className="settings-stack">
          <article className="settings-card">
            <div className="settings-switch-row">
              <h4>自动缓存上限</h4>
              <Choice
                label="自动缓存上限"
                options={budgets}
                value={String(index.limit)}
                onChange={changeLimit}
                disabled={blocked}
              />
            </div>
            <p className="stage-limit-note">超出上限时，优先清理较久未用的资源。</p>
            {pending?.limit && confirmation()}
          </article>
          <article className="settings-card">
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <h4>资源缓存</h4>
                <p>模型、背景、图片和语音</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-label="清理资源缓存"
                disabled={blocked || !resources}
                onClick={clear}
              >
                清理
              </Button>
            </div>
            {pending?.clear && confirmation()}
          </article>
          <article className="settings-card">
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <h4>聊天记录</h4>
                <p>
                  {history.count
                    ? history.count + ' 个对话 · 约 ' + formatBytes(history.automatic)
                    : '暂无自动缓存的对话'}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-label="清理本机聊天记录"
                disabled={blocked || !history.count}
                onClick={clearHistory}
              >
                清理
              </Button>
            </div>
            {pending?.history && confirmation()}
          </article>
        </div>
      </section>
      <section>
        <h3>离线保存</h3>
        {copy.error && <p role="alert">{copy.error}</p>}
        {legacy && <p>电脑端需要更新才能继续下载。已有记录和资源仍保留在本机。</p>}
        {download && !copy.chats.some((item) => item.id === download.id) && (
          <DownloadStatus task={download} controls={store.downloads} offline={offline || legacy} />
        )}
        <div className="settings-card stage-saved">
          <details open={!!download}>
            <summary>
              对话<span>{savedChats.length}</span>
              <ChevronRight size={16} />
            </summary>
            <div className="settings-stack">
              {savedChats.length ? (
                savedChats.map(chatOption)
              ) : (
                <p>点击侧栏中对话旁的下载图标，可离线保存完整内容。</p>
              )}
            </div>
          </details>
          <details>
            <summary>
              角色<span>{fixedRoles.length}</span>
              <ChevronRight size={16} />
            </summary>
            <div className="settings-stack">
              {fixedRoles.length ? (
                fixedRoles.map(item)
              ) : (
                <p>在角色管理中选择「离线保存」，即可保存服装和背景。</p>
              )}
            </div>
          </details>
        </div>
      </section>
    </div>
  )
}
