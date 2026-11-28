import { useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import {
  domesticDownloads,
  domesticDownloadState,
  internationalDownloads
} from '../../../../shared/contracts/downloads.js'

const mirrors = [
  { key: 'update', title: '更新下载来源', domestic: 'CDN', international: 'GitHub' },
  { key: 'live2d', title: 'Live2D V3 模型下载', domestic: 'ModelScope', international: 'R2' },
  { key: 'voice', title: '语音模型下载', domestic: 'ModelScope', international: 'Hugging Face' }
]

/** @param {object} props 已保存的下载偏好及业务客户端。 @returns {import('react').ReactElement|null} 镜像设置。 */
export function DownloadMirrors({ preferences, client }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!preferences) return null
  const groupState = domesticDownloadState(preferences)

  async function save(patch) {
    setSaving(true)
    setError('')
    try {
      await client.settings.update({ downloads: patch })
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(false)
    }
  }

  function togglePreset() {
    void save(groupState === true ? internationalDownloads : domesticDownloads)
  }

  function toggleMirror(event) {
    const key = event.currentTarget.dataset.mirror
    const next =
      preferences[key] === domesticDownloads[key]
        ? internationalDownloads[key]
        : domesticDownloads[key]
    void save({ [key]: next })
  }

  function toggleDetails() {
    void save({ detailed: !preferences.detailed })
  }

  return (
    <div className="settings-stack">
      <article className="settings-card settings-mirror-card">
        {preferences.detailed ? (
          mirrors.map(({ key, title, domestic, international }) => {
            const checked = preferences[key] === domesticDownloads[key]
            return (
              <button
                key={key}
                className="settings-preview-switch"
                type="button"
                role="switch"
                aria-label={`${title}（${domestic} / ${international}）`}
                aria-checked={checked}
                data-mirror={key}
                disabled={saving}
                onClick={toggleMirror}
              >
                <span>
                  {title} · {checked ? domestic : international}
                </span>
                <span className="tool-switch" aria-hidden="true" data-state={String(checked)}>
                  <i />
                </span>
              </button>
            )
          })
        ) : (
          <button
            className="settings-preview-switch"
            type="button"
            role="checkbox"
            aria-checked={groupState}
            disabled={saving}
            onClick={togglePreset}
          >
            <span>使用国内镜像下载{groupState === 'mixed' ? ' · 已自定义' : ''}</span>
            <span className="tool-switch" aria-hidden="true" data-state={String(groupState)}>
              <i />
            </span>
          </button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={toggleDetails}>
          {preferences.detailed ? '简单设置' : '详细设置'}
        </Button>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </article>
    </div>
  )
}
