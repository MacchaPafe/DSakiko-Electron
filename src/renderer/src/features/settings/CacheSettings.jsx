import { useCallback, useEffect, useState } from 'react'
import { platformHost } from '../../host/platform.js'
import { Info, RefreshCw } from 'lucide-react'
import { Choice } from '../../components/ui/Choice.jsx'
import { Button } from '../../components/ui/button.jsx'
import { formatBytes } from '../setup/presentation.js'
import './storage.css'

const limits = [0, 128, 256, 512, 1000, 2000].map((mb) => ({
  value: String(mb * 1_000_000),
  label: mb ? formatBytes(mb * 1_000_000, 0) : '关闭缓存'
}))

/** @param {{cache:import('../../host/platform.js').PlatformHost['resourceCache']}} props 仅管理当前浏览器的模型与背景文件。
 * @returns {import('react').ReactElement} 本机缓存用量和容量设置。
 */
export function CacheSettings({ cache }) {
  const android = Boolean(platformHost().computer)
  const location = android ? '此设备' : '此浏览器'
  const [state, setState] = useState(null)
  const [action, setAction] = useState(null)
  const [problem, setProblem] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    try {
      setState(await cache.overview())
      setProblem('')
    } catch {
      setProblem(
        android
          ? '无法读取本机资源缓存，请稍后重试。'
          : '无法读取此浏览器的资源缓存。请检查网站存储权限后重试。'
      )
    }
  }, [cache, android])
  useEffect(() => {
    const stop = cache.subscribe(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      stop()
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, cache])
  async function save(next) {
    setBusy(true)
    setMessage('')
    try {
      if (next.clear) await cache.clear()
      else await cache.configure({ limitBytes: next.limit })
      setAction(null)
      setMessage(next.success)
      await refresh()
    } catch {
      setProblem('无法更改缓存，请检查浏览器存储空间后重试。')
    } finally {
      setBusy(false)
    }
  }
  function selectLimit(value) {
    const limit = Number(value)
    const next = { limit, success: limit ? '已更新缓存上限。' : '已关闭并清空资源缓存。' }
    setMessage('')
    if (limit >= state.usedBytes && limit !== 0) {
      setAction(null)
      void save(next)
      return
    }
    next.confirm = limit ? '确认调整' : '关闭并清空'
    next.description = limit
      ? '将移除最久没用的文件，把缓存降至 ' + formatBytes(limit, 0) + ' 以内。'
      : '关闭后将清空' + location + '的资源缓存。'
    setAction(next)
  }
  function requestClear() {
    setMessage('')
    setAction({
      clear: true,
      confirm: '确认清空',
      success: '已清空资源缓存。',
      description:
        '清空' +
        location +
        '中 ' +
        formatBytes(state.usedBytes) +
        ' 的资源缓存？当前显示的角色不会受到影响。'
    })
  }
  function confirm() {
    void save(action)
  }
  function cancel() {
    setAction(null)
  }
  function confirmation() {
    return (
      <div className="cache-confirm" role="group" aria-label="确认缓存操作">
        <p>{action.description}</p>
        <div>
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button size="sm" disabled={busy} onClick={confirm}>
            {busy ? '正在处理…' : action.confirm}
          </Button>
        </div>
      </div>
    )
  }
  const limit = state?.limitBytes
  return (
    <div className="storage-page cache-settings">
      <section>
        <div className="storage-summary">
          <div>
            <p>{location}的 Live2D 模型和背景缓存</p>
            <strong>
              {state ? formatBytes(state.usedBytes) : '—'}{' '}
              {limit > 0 && <small>/ {formatBytes(limit, 0)}</small>}
            </strong>
          </div>
          <Button size="sm" variant="ghost" onClick={refresh} disabled={busy}>
            <RefreshCw size={14} />
            刷新
          </Button>
        </div>
        {limit > 0 && (
          <div
            className="storage-meter"
            role="meter"
            aria-label="资源缓存用量"
            aria-valuenow={state.usedBytes}
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuetext={formatBytes(state.usedBytes)}
          >
            <span style={{ width: (100 * state.usedBytes) / limit + '%' }} />
          </div>
        )}
        {limit === 0 && <p>缓存已关闭。每次加载模型和背景时都会从电脑读取文件。</p>}
      </section>
      {state && (
        <section>
          <h3>缓存管理</h3>
          <article className="settings-card">
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <h4>缓存上限</h4>
                <p>空间不足时，优先移除最久没用的文件。</p>
              </div>
              <Choice
                label="缓存上限"
                options={limits}
                value={String(action?.limit ?? limit)}
                disabled={busy}
                onChange={selectLimit}
              />
            </div>
            {action && !action.clear && confirmation()}
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <h4>清空资源缓存</h4>
                <p>
                  {android
                    ? '清理本机缓存，保留配对信息和草稿。'
                    : '清理当前浏览器上的缓存，不会影响你的数据。'}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={requestClear}
                disabled={busy || !state.usedBytes}
              >
                清空缓存
              </Button>
            </div>
            {action?.clear && confirmation()}
          </article>
          <p role="status" className="settings-ok">
            {message}
          </p>
          <p className="cache-note">
            <Info size={15} />
            浏览器也可能自动清理缓存。下次使用时，缺少的文件会从电脑重新下载。
          </p>
        </section>
      )}
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}
