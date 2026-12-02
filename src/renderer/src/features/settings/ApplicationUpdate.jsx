import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import Markdown from 'react-markdown'
import { WebLink } from '../home/DialogueMarkdown.jsx'
import { formatUpdateStatus } from './update-status.js'
import { Button } from '../../components/ui/button.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import { desktopHost } from '../../host/desktop.js'
import { acceptsPrereleases } from '../../../../shared/contracts/downloads.js'

const markdownComponents = { a: WebLink }

/** @param {object} props 状态说明和对应版本的 Markdown 正文。 */
function UpdateDetails({ status, releaseNotes }) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return (
    <>
      <div className="settings-update-summary">
        <span role="status">{status}</span>
        {releaseNotes && (
          <button
            type="button"
            className="settings-update-disclosure"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            更新日志 <ChevronDown size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      {releaseNotes && (
        <div id={id} hidden={!expanded} className="settings-release-notes">
          {expanded && (
            <Markdown skipHtml disallowedElements={['img']} components={markdownComponents}>
              {releaseNotes}
            </Markdown>
          )}
        </div>
      )}
    </>
  )
}

/**
 * 渲染“程序更新”分组，拆分为“关于与检查更新”和“使用预发布版本”两张独立卡片。
 * @param {object} props 下载偏好、业务客户端及跳转到下载镜像的回调。
 * @returns {import('react').ReactElement} 程序更新设置分组。
 */
export function ApplicationUpdate({
  preferences,
  client,
  onMirrors,
  diagnosticsEnabled = false,
  updateState,
  focus = false
}) {
  const { update, readError } = updateState
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [versionClicks, setVersionClicks] = useState(0)
  const [unlockHint, setUnlockHint] = useState('')
  const prereleaseSwitchId = useId()
  const prereleaseHintId = `${prereleaseSwitchId}-hint`
  const section = useRef(null)

  useEffect(() => {
    if (focus) section.current?.scrollIntoView({ block: 'start' })
  }, [focus])

  const prerelease = acceptsPrereleases(preferences?.prerelease, update?.installedVersion ?? '')
  const busy = ['checking', 'downloading', 'preparing'].includes(update?.phase)
  const statusText = formatUpdateStatus(update)
  const displayError = error || update?.error || readError

  async function act(action) {
    setError('')
    try {
      const result = await desktopHost().appUpdate(action)
      if (result.problem) setError(result.problem.message)
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function handleTogglePrerelease(nextChecked) {
    setError('')
    setSaving(true)
    try {
      // 仅持久化预发布偏好，避免切换开关时打断界面，由用户主动点击“检查更新”后再查询。
      await client.settings.update({ downloads: { prerelease: nextChecked } })
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(false)
    }
  }

  function handleCheckUpdate() {
    void act('check')
  }

  function handleInstallUpdate() {
    void act('install')
  }

  async function handleVersionClick() {
    if (diagnosticsEnabled) return
    const nextCount = versionClicks + 1
    if (nextCount >= 5) {
      setVersionClicks(0)
      setUnlockHint('已开启开发者诊断模式。')
      try {
        await client.settings.update({ diagnostics: { enabled: true } })
      } catch (failure) {
        setError(failure.message)
      }
      return
    }
    setVersionClicks(nextCount)
    if (nextCount >= 3) {
      setUnlockHint(`再点击 ${5 - nextCount} 次开启开发者模式`)
    }
  }

  return (
    <section aria-label="程序更新" ref={section}>
      <h3>程序更新</h3>
      <div className="settings-stack">
        <article className="settings-card settings-update-card">
          <div className="settings-update-row">
            <div className="settings-update-meta">
              <h4>关于</h4>
              <p className="diag-version-trigger" onClick={handleVersionClick}>
                {update?.installedVersion ? `当前版本 ${update.installedVersion}` : '正在读取版本…'}
              </p>
              {unlockHint && (
                <p className="settings-update-status" role="status">
                  {unlockHint}
                </p>
              )}
            </div>
            <div className="settings-update-actions">
              {update?.phase === 'ready' ? (
                <Button size="sm" onClick={handleInstallUpdate}>
                  重启并安装
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!update || busy || update.phase === 'unavailable'}
                  onClick={handleCheckUpdate}
                >
                  {update?.phase === 'checking' ? '正在检查…' : '检查更新'}
                </Button>
              )}
            </div>
          </div>
          {statusText && (
            <UpdateDetails
              key={update.version}
              status={statusText}
              releaseNotes={update.releaseNotes}
            />
          )}
          {displayError && (
            <div className="settings-update-error">
              <p className="settings-error" role="alert">
                {displayError}
              </p>
              {update?.error && onMirrors && (
                <Button size="sm" variant="ghost" onClick={onMirrors}>
                  查看下载镜像
                </Button>
              )}
            </div>
          )}
        </article>

        <article className="settings-card settings-switch-card">
          <div className="settings-switch-row">
            <div className="settings-switch-copy">
              <label className="settings-switch-title" htmlFor={prereleaseSwitchId}>
                使用预发布版本
              </label>
              <p id={prereleaseHintId}>
                开启后可在检查更新时获取测试版，提前体验新功能，但稳定性可能不如正式版。
              </p>
            </div>
            <Switch
              id={prereleaseSwitchId}
              checked={prerelease}
              aria-describedby={prereleaseHintId}
              disabled={!preferences || saving}
              onCheckedChange={handleTogglePrerelease}
            />
          </div>
        </article>
      </div>
    </section>
  )
}
