import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { desktopHost } from '../../host/desktop.js'
import { acceptsPrereleases } from '../../../../shared/contracts/downloads.js'

const status = {
  unavailable: '当前构建不支持应用内更新。',
  checking: '正在检查更新…',
  downloading: '正在下载更新',
  preparing: '正在验证和准备更新',
  ready: '更新已就绪',
  current: '当前已是最新版本。'
}

/** @param {object} props 下载偏好及业务客户端。 @returns {import('react').ReactElement} 更新进度和预发布开关。 */
export function ApplicationUpdate({ preferences, client, onMirrors }) {
  const [update, setUpdate] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const host = desktopHost()
    if (!host.appUpdate) return
    let mounted = true
    const unsubscribe = host.onAppUpdate(setUpdate)
    void host
      .appUpdate('state')
      .then(({ result, problem }) => {
        if (!mounted) return
        if (problem) setError(problem.message)
        else setUpdate(result)
      })
      .catch((failure) => {
        if (mounted) setError(failure.message)
      })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  const prerelease = acceptsPrereleases(preferences?.prerelease, update?.installedVersion ?? '')
  const busy = ['checking', 'downloading', 'preparing'].includes(update?.phase)

  async function act(action) {
    setError('')
    try {
      const result = await desktopHost().appUpdate(action)
      if (result.problem) setError(result.problem.message)
      else setUpdate(result.result)
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function togglePrerelease() {
    setError('')
    setSaving(true)
    try {
      await client.settings.update({ downloads: { prerelease: !prerelease } })
      await act('check')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(false)
    }
  }

  function check() {
    void act('check')
  }
  function install() {
    void act('install')
  }

  return (
    <section aria-label="程序更新">
      <h3>程序更新</h3>
      <div className="settings-card">
        {update?.installedVersion && <p>当前版本 {update.installedVersion}</p>}
        <button
          className="settings-preview-switch"
          type="button"
          role="switch"
          aria-checked={prerelease}
          disabled={!preferences || busy || saving}
          onClick={togglePrerelease}
        >
          接收预发布版本
          <span className="tool-switch" aria-hidden="true" data-state={String(prerelease)}>
            <i />
          </span>
        </button>
        <p role="status">
          {status[update?.phase]} {update?.version}{' '}
          {busy && update.percent !== null ? `${Math.floor(update.percent)}%` : ''}
          {update?.source && (update.source === 'cdn' ? ' · CDN' : ' · GitHub')}
        </p>
        {(error || update?.error) && (
          <p className="settings-error" role="alert">
            {error || update.error}
          </p>
        )}
        {update?.error && (
          <Button size="sm" variant="ghost" onClick={onMirrors}>
            下载镜像
          </Button>
        )}
        {update?.phase === 'ready' ? (
          <Button size="sm" onClick={install}>
            重启并安装
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={!update || busy} onClick={check}>
            检查更新
          </Button>
        )}
      </div>
    </section>
  )
}
