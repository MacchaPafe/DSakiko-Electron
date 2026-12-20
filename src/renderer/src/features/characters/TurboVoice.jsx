import { useEffect, useState } from 'react'
import { turboPreference, turboPatch, usesTurbo } from '../../../../shared/turbo-voice.js'
import { Button } from '../../components/ui/button.jsx'
import { SwitchRow } from '../settings/SwitchSetting.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'

/** 共享权重只在合成时绑定，允许用户保留自定义 GPT 和默认录音。 */
export function TurboVoice({ client, characterId, recommended, voice, missing, onAvailable }) {
  const [settings, setSettings] = useState(null)
  const [state, setState] = useState(null)
  const gpt = voice.gptWeights?.id
  const audio = voice.defaultReference?.audio?.id
  const [error, setError] = useState('')
  const original = !!voice.sovitsWeights
  useEffect(() => {
    let current = true
    async function load() {
      const value = await client.settings.get()
      const result = await client.setup.checkTurboMaterials(
        gpt ? { id: gpt } : null,
        audio ? { id: audio } : null
      )
      if (current) {
        setSettings(value)
        setState(result)
      }
    }
    load().catch((problem) => {
      if (current) setError(problem.message)
    })
    return () => {
      current = false
    }
  }, [client, characterId, gpt, audio])
  const available = state?.installed
  const enabled =
    !!settings &&
    !!state?.usable &&
    !missing.length &&
    usesTurbo(settings, characterId, recommended || !original)
  useEffect(() => {
    onAvailable(enabled)
  }, [enabled, onAvailable])
  const { saving, problem, save } = useSaveAction(async (checked) => {
    const current = await client.settings.get()
    const patch = turboPatch(current, [{ characterId, enabled: checked }])
    setSettings(await client.settings.update(patch, { expectedRevision: current.revision }))
  })
  if (error) return <p role="alert">{error}</p>
  if (!settings) return null
  let hint = '改用 V5 Turbo 合成语音，沿用当前 GPT 和参考音频。'
  if (!available) hint = '请先在「设置 → 附加资源下载」中安装 V5 Turbo。'
  else if (missing.length) hint = '请先补齐' + missing.join('、') + '。'
  else if (!state?.usable) hint = 'GPT 模型或参考录音不可用，请检查文件。'
  else if (!original && enabled)
    hint = '当前仅配置了 V5 Turbo。切回原模型前，请先补齐 SoVITS 权重。'
  const auto = turboPreference(settings, characterId) === 'auto'
  return (
    <>
      <SwitchRow
        title="此角色使用 V5 Turbo"
        checked={enabled}
        badge={auto ? '自动' : null}
        disabled={saving || !state?.usable || !!missing.length || (enabled && !original)}
        hint={hint}
        problem={problem}
        onCheckedChange={save}
      />
      {!auto && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={saving}
          onClick={() => save(null)}
        >
          恢复自动选择
        </Button>
      )}
    </>
  )
}
