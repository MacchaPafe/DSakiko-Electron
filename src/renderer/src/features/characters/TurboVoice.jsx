import { useEffect, useState } from 'react'
import { usesTurbo } from '../../../../shared/turbo-voice.js'
import { Button } from '../../components/ui/button.jsx'
import { Choice } from '../../components/ui/Choice.jsx'
import { InstallResource } from '../settings/InstallResource.jsx'

import { voiceVersion } from '../settings/voice-version.js'

/** 仅展示该人格已有或能够补齐的合成方式，不列出无关引擎版本。 */
export function TurboVoice({
  client,
  characterId,
  form,
  voice,
  info,
  option,
  install,
  onChange,
  dirty,
  onClose
}) {
  const [state, setState] = useState(null)
  const gpt = voice.gptWeights?.id
  const audio = voice.defaultReference?.audio?.id
  const weights = voice.sovitsWeights?.id
  useEffect(() => {
    let current = true
    const ref = (id) => (id ? { id } : null)
    Promise.all([
      client.settings.get(),
      client.setup.checkTurboMaterials(ref(gpt), ref(audio), ref(weights))
    ]).then(
      ([settings, result]) => {
        if (current) setState({ ...result, settings, weights })
      },
      (error) => {
        if (current) setState({ error: error.message })
      }
    )
    return () => {
      current = false
    }
  }, [client, gpt, audio, weights])
  if (state?.error) return <p role="alert">{state.error}</p>
  if (!state || state.weights !== weights) return null
  const packaged = weights
    ? weights === info?.packageWeights
    : info?.architecture && info.architecture !== 'v5turbo'
  const version =
    voiceVersion(state.architecture) ?? (packaged ? voiceVersion(info?.architecture) : null)
  let name = version ? version + '（自定义）' : '自定义 SoVITS 模型'
  if (packaged) name = version ?? '语音包模型'
  const auto = usesTurbo(state.settings, characterId, info?.turboRecommended || !weights)
  let selected = form.voiceMode ?? (auto ? 'v5turbo' : 'original')
  if (!state.installed && weights) selected = 'original'
  const options = []
  if (gpt || weights)
    options.push({
      value: 'v5turbo',
      label: info?.turboRecommended ? 'V5 Turbo（推荐）' : 'V5 Turbo',
      disabled: !state.installed
    })
  if (weights || packaged) options.push({ value: 'original', label: name, disabled: !weights })
  if (!options.length) return null
  const shared = !state.installed && !!gpt
  const bundled = !weights && !!packaged && option?.available && !option.updateAvailable
  return (
    <div className="voice-method">
      <h3>合成方式</h3>
      {options.length === 1 && state.installed && !weights && !voice.sharedSovits ? (
        <Button size="sm" variant="outline" onClick={() => onChange('v5turbo')}>
          使用 V5 Turbo 共享模型
        </Button>
      ) : (
        <Choice segmented label="合成方式" options={options} value={selected} onChange={onChange} />
      )}
      {shared && (
        <InstallResource
          {...install}
          client={client}
          target="gsv.v5turbo"
          label="下载 V5 Turbo"
          disabled={dirty}
          onStarted={onClose}
        />
      )}
      {bundled && (
        <InstallResource
          {...install}
          client={client}
          target={option.id}
          mode="original"
          formId={form.id}
          label={'下载 ' + (version ?? '语音包模型')}
          disabled={dirty}
          onStarted={onClose}
        />
      )}
      {(shared || bundled) && (
        <p className="role-section-desc">
          {dirty ? '请先保存修改，再补齐模型。' : '下载完成后，可在这里切换合成方式。'}
        </p>
      )}
    </div>
  )
}
