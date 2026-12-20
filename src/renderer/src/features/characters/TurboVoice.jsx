import { useEffect, useState } from 'react'
import { SwitchRow } from '../settings/SwitchSetting.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'

/** @param {object} props 本地角色和后端。 @returns {import('react').ReactElement|null} 不改变角色包和原权重的选项。 */
export function TurboVoice({ client, characterId }) {
  const [settings, setSettings] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    client.settings
      .get()
      .then((value) => {
        if (current) setSettings(value)
      })
      .catch((problem) => {
        if (current) setError(problem.message)
      })
    return () => {
      current = false
    }
  }, [client, characterId])
  const selected = settings?.v5TurboCharacters ?? []
  const enabled = selected.includes(characterId)
  const files = settings?.speechStartup?.gptSovits?.resources?.versions?.v5turbo
  const available = Boolean(files?.baseSovits && files.vocoder)
  const { saving, problem, save } = useSaveAction(async (checked) => {
    const current = await client.settings.get()
    const ids = new Set(current.v5TurboCharacters)
    if (checked) ids.add(characterId)
    else ids.delete(characterId)
    setSettings(
      await client.settings.update(
        { v5TurboCharacters: [...ids] },
        { expectedRevision: current.revision }
      )
    )
  })
  if (error) return <p role="alert">{error}</p>
  if (!settings) return null
  return (
    <SwitchRow
      title="此角色使用 V5 Turbo"
      checked={enabled}
      disabled={saving || (!available && !enabled)}
      hint={
        available
          ? '改用 V5 Turbo 合成语音，效果更佳。'
          : '请先在「设置 → 附加资源下载」中安装 V5 Turbo。'
      }
      problem={problem}
      onCheckedChange={save}
    />
  )
}
