import { forwardRef, useId, useState } from 'react'
import { Tab, TabList, Tabs } from '../../components/ui/segmented-tabs.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import {
  domesticDownloads,
  domesticDownloadState,
  internationalDownloads
} from '../../../../shared/contracts/downloads.js'

const MIRROR_ITEMS = [
  {
    key: 'update',
    title: '程序更新',
    domestic: { value: domesticDownloads.update, label: 'CDN' },
    international: { value: internationalDownloads.update, label: 'GitHub' }
  },
  {
    key: 'live2d',
    title: 'Live2D 模型',
    domestic: { value: domesticDownloads.live2d, label: 'ModelScope' },
    international: { value: internationalDownloads.live2d, label: 'R2' }
  },
  {
    key: 'backgrounds',
    title: '背景图片',
    domestic: { value: domesticDownloads.backgrounds, label: 'ModelScope' },
    international: { value: internationalDownloads.backgrounds, label: 'R2' }
  },
  {
    key: 'voice',
    title: 'GPT-SoVITS 模型',
    domestic: { value: domesticDownloads.voice, label: 'ModelScope' },
    international: { value: internationalDownloads.voice, label: 'Hugging Face' }
  }
]

/**
 * 获取单个下载项当前生效的来源名称与镜像类型。
 * @param {typeof MIRROR_ITEMS[number]} item 镜像配置项定义。
 * @param {import('../../../../shared/contracts/downloads.js').DownloadPreferences} preferences 当前下载偏好。
 * @returns {{ label: string, isDomestic: boolean }} 当前来源显示名称及是否国内镜像。
 */
function describeMirrorSource(item, preferences) {
  const isDomestic = preferences[item.key] === item.domestic.value
  return {
    label: isDomestic ? item.domestic.label : item.international.label,
    isDomestic
  }
}

/**
 * 生成简略模式下的来源摘要说明，让用户直观了解当前各类数据的下载位置。
 * @param {import('../../../../shared/contracts/downloads.js').DownloadPreferences} preferences 当前下载偏好。
 * @param {boolean|'mixed'} groupState 简略模式总开关状态。
 * @returns {string} 当前下载来源描述文本。
 */
function buildPresetDescription(preferences, groupState) {
  const details = '程序更新、Live2D 模型、背景图片与 GPT-SoVITS 模型'

  if (groupState === true) return `当前从国内镜像下载${details}。`
  if (groupState === false) return `当前从国际源下载${details}。`
  return `当前已自定义：${details}。点击开关可统一切换为国内镜像。`
}

/**
 * “下载镜像”设置分组，支持“简略”总开关（含半选态）与“详细”分项双选切换。
 * @param {object} props 已保存的下载偏好、业务客户端及高亮状态。
 * @returns {import('react').ReactElement|null} 下载镜像设置分组。
 */
export const DownloadMirrors = forwardRef(function DownloadMirrors(
  { preferences, client, highlighted = false },
  ref
) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const presetSwitchId = useId()
  const presetHintId = `${presetSwitchId}-hint`

  if (!preferences) return null

  const groupState = domesticDownloadState(preferences)
  const mode = preferences.detailed ? 'detailed' : 'simple'
  const presetDescription = buildPresetDescription(preferences, groupState)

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

  function handleModeChange(nextMode) {
    const detailed = nextMode === 'detailed'
    if (detailed === preferences.detailed) return
    void save({ detailed })
  }

  function handleTogglePreset() {
    void save(groupState === true ? internationalDownloads : domesticDownloads)
  }

  function handleSelectMirror(event) {
    const { mirror, value } = event.currentTarget.dataset
    if (!mirror || !value || preferences[mirror] === value) return
    void save({ [mirror]: value })
  }

  return (
    <section ref={ref} aria-label="下载镜像">
      <div className="settings-group-title">
        <h3>下载镜像</h3>
        <Tabs value={mode} onValueChange={handleModeChange}>
          <TabList className="settings-mirror-mode-tabs" aria-label="下载镜像设置模式">
            <Tab value="simple" disabled={saving}>
              简略
            </Tab>
            <Tab value="detailed" disabled={saving}>
              详细
            </Tab>
          </TabList>
        </Tabs>
      </div>

      <article
        className="settings-card settings-mirror-card"
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {mode === 'simple' ? (
          <div className="settings-switch-row">
            <div className="settings-switch-copy">
              <div className="settings-switch-heading">
                <label className="settings-switch-title" htmlFor={presetSwitchId}>
                  使用国内镜像下载
                </label>
                {groupState === 'mixed' && <span className="settings-inline-badge">已自定义</span>}
              </div>
              <p id={presetHintId}>{presetDescription}</p>
            </div>
            <Switch
              id={presetSwitchId}
              checked={groupState === true}
              mixed={groupState === 'mixed'}
              aria-describedby={presetHintId}
              disabled={saving}
              onCheckedChange={handleTogglePreset}
            />
          </div>
        ) : (
          <div className="settings-mirror-list">
            {MIRROR_ITEMS.map((item) => {
              const { label, isDomestic } = describeMirrorSource(item, preferences)
              const choices = [item.domestic, item.international]
              return (
                <div key={item.key} className="settings-mirror-row">
                  <div className="settings-mirror-row-copy">
                    <h4>{item.title}</h4>
                    <p>
                      当前从 {label} 下载（{isDomestic ? '国内镜像' : '国际源'}）
                    </p>
                  </div>
                  <div
                    className="segmented-tabs settings-segment"
                    role="group"
                    aria-label={`${item.title}下载来源`}
                  >
                    {choices.map((choice) => {
                      const active = preferences[item.key] === choice.value
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          data-state={active ? 'active' : 'inactive'}
                          aria-pressed={active}
                          data-mirror={item.key}
                          data-value={choice.value}
                          disabled={saving}
                          onClick={handleSelectMirror}
                        >
                          {choice.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </article>
    </section>
  )
})
