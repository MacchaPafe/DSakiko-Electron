import { useEffect, useState } from 'react'
import { turboAvailable, turboPatch, usesTurbo } from '../../../../shared/turbo-voice.js'
import { SwitchRow } from '../settings/SwitchSetting.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'

/** @param {object} props 本地角色和后端。 @returns {import('react').ReactElement|null} 不改变角色包和原权重的选项。 */
export function TurboVoice({ client, characterId, recommended }) {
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
  const enabled = settings && usesTurbo(settings, characterId, recommended)
  const available = settings && turboAvailable(settings)
  const { saving, problem, save } = useSaveAction(async (checked) => {
    const current = await client.settings.get()
    setSettings(
      await client.settings.update(turboPatch(current, [{ characterId, enabled: checked }]), {
        expectedRevision: current.revision
      })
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
