import { JapaneseReadings } from './JapaneseReadings.jsx'
import { Choice } from '../../components/ui/Choice.jsx'
import { useSettingDraft } from './use-setting-draft.js'
import { useSaveAction } from '../../components/ui/use-save-action.js'
import { RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { Slider } from '../../components/ui/slider.jsx'
import { SwitchSetting } from './SwitchSetting.jsx'
import {
  DEFAULT_SPEECH_PAUSE_MS,
  DEFAULT_SPEECH_SPEED,
  DEFAULT_V5_SPEECH_SPEED
} from '../../../../shared/contracts/speech.js'

const SPEECH_SAMPLE_STEPS = [4, 8, 16, 32]
const DEVICE_OPTIONS = [
  { value: 'auto', label: '自动' },
  { value: 'cpu', label: 'CPU' },
  { value: 'mps', label: 'Apple MPS' }
]
const DEVICE_HINTS = {
  auto: '仅 V5 Turbo 使用 Apple MPS，其他模型使用 CPU。',
  cpu: '所有语音模型都使用 CPU。',
  mps: '所有语音模型都使用 Apple MPS。'
}
const PRECISION_HINTS = {
  auto: 'CPU 和 Apple MPS 均使用 FP32。',
  cpu: 'CPU 运行只能使用 FP32。',
  cuda: 'FP16 可减少显存占用，速度更快。',
  mps: 'MPS 运行只能使用 FP32。'
}

const SPEECH_SPEED_MIN = 0.6
const SPEECH_SPEED_MAX = 1.4
const SPEECH_PAUSE_MIN_S = 0.1
const SPEECH_PAUSE_MAX_S = 0.8
const SPEECH_SLIDER_STEP = 0.05

function roundTwoDecimals(value) {
  return Math.round(value * 100) / 100
}

function SpeechSliderCard({
  title,
  description,
  value,
  defaultValue,
  min,
  max,
  step,
  formatValue,
  resetLabel,
  defaultHint,
  resetting,
  problem,
  onChange,
  onCancel,
  onCommit,
  onReset
}) {
  const isDefault = Math.abs(value - defaultValue) < 0.001
  const [dragId, setDragId] = useState(0)
  function cancelDrag() {
    // 纵向滚动由浏览器接管时没有 pointerup。丢弃预览，并清除 Radix 缓存的轨道位置。
    onCancel()
    setDragId((id) => id + 1)
  }
  return (
    <article className="settings-card settings-speech-card">
      <div className="settings-speech-header">
        <div>
          <h4>{title}</h4>
          <p>{description}</p>
        </div>
        <div className="settings-speech-controls">
          <output className="settings-speech-value">{formatValue(value)}</output>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="settings-speech-reset"
            disabled={resetting || isDefault}
            aria-label={resetLabel}
            title={defaultHint}
            onClick={onReset}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="settings-speech-slider-row">
        <Slider
          key={dragId}
          onPointerCancel={cancelDrag}
          min={min}
          max={max}
          step={step}
          value={[value]}
          aria-label={title}
          aria-valuetext={formatValue(value)}
          onValueChange={([next]) => onChange(next)}
          onValueCommit={([next]) => onCommit(next)}
        />
        <div className="settings-speech-bounds" aria-hidden="true">
          <span>{formatValue(min)}</span>
          <span>{formatValue(max)}</span>
        </div>
      </div>
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </article>
  )
}

function SpeedSetting({ title, description, value, defaultValue, resetLabel, onSave }) {
  const speed = useSettingDraft(value ?? defaultValue, (next) => onSave(roundTwoDecimals(next)))
  return (
    <SpeechSliderCard
      title={title}
      description={description}
      value={speed.value}
      defaultValue={defaultValue}
      min={SPEECH_SPEED_MIN}
      max={SPEECH_SPEED_MAX}
      step={SPEECH_SLIDER_STEP}
      formatValue={(next) => `${next.toFixed(2)}×`}
      resetLabel={resetLabel}
      defaultHint={`恢复默认（${defaultValue.toFixed(2)}×）`}
      resetting={speed.resetting}
      problem={speed.problem}
      onChange={speed.change}
      onCancel={speed.cancel}
      onCommit={(next) => void speed.commit(next)}
      onReset={() => void speed.commit(defaultValue, true)}
    />
  )
}

function SpeechChoice({ title, hint, options, value, onSelect }) {
  const { saving, problem, save: select } = useSaveAction(onSelect)

  return (
    <article className="settings-card settings-switch-card">
      <div className="settings-switch-row settings-speech-choice">
        <div className="settings-switch-copy">
          <h4>{title}</h4>
          <p>{hint}</p>
        </div>
        <Choice
          segmented
          label={title}
          value={value}
          options={options.map((choice) =>
            typeof choice === 'object' ? choice : { value: choice, label: String(choice) }
          )}
          disabled={saving}
          onChange={select}
        />
      </div>
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </article>
  )
}

/**
 * 语音合成（GPT-SoVITS）全局设置页，按「朗读与合成」与「引擎与性能」分组展示。
 * @param {{ settings: import('../../../../shared/contracts/settings.js').GlobalSettings | null, appleSilicon: boolean, client: import('../../backend/client.js').BackendClient }} props 全局设置与后端客户端。
 * @returns {import('react').ReactElement | null} 语音合成设置视图。
 */
export function SpeechSettings({ settings, client, flow, appleSilicon }) {
  const speech = settings?.speech
  const pause = useSettingDraft(
    (speech?.sentencePauseMs ?? DEFAULT_SPEECH_PAUSE_MS) / 1000,
    (value) => flow.saveSpeechSetting('sentencePauseMs', Math.round(value * 1000))
  )
  if (!speech) return null

  const startup = settings.speechStartup
  const gsv = startup?.gptSovits
  const hasTurbo = Boolean(gsv?.resources?.versions?.v5turbo?.vocoder)
  const steps = speech.sampling?.sampleSteps ?? 16
  const defaultPauseSeconds = DEFAULT_SPEECH_PAUSE_MS / 1000

  function saveSteps(sampleSteps) {
    const sampling = speech.sampling ?? { topK: 15, topP: 1, temperature: 1, seed: -1 }
    return client.settings.update(
      { speech: { sampling: { ...sampling, sampleSteps } } },
      { expectedRevision: settings.revision }
    )
  }

  function saveDevice(device) {
    if (device === gsv.device) return
    return client.settings.update(
      { speechStartup: { gptSovits: { device } } },
      { expectedRevision: settings.revision }
    )
  }

  function savePrecision(choice) {
    const precision = choice === 'FP16' ? 'float16' : 'float32'
    return client.settings.update({ speechStartup: { gptSovits: { precision } } })
  }

  function saveWarmup(warmupOnStartup) {
    return client.settings.update({ speechStartup: { warmupOnStartup } })
  }

  function saveResidentModels(maxResidentModels) {
    return client.settings.update({ speechStartup: { maxResidentModels } })
  }

  return (
    <>
      <section aria-label="朗读与合成">
        <h3>朗读与合成</h3>
        <div className="settings-stack">
          <SpeedSetting
            title="回复语速"
            description={hasTurbo ? '适用于 V5 Turbo 以外的模型' : '用于单人对话和小剧场'}
            value={speech.speed}
            defaultValue={DEFAULT_SPEECH_SPEED}
            resetLabel="恢复默认语速"
            onSave={(value) => flow.saveSpeechSetting('speed', value)}
          />
          {hasTurbo && (
            <SpeedSetting
              title="V5 Turbo 语速"
              description="用于所有使用 V5 Turbo 的角色"
              value={speech.v5Speed}
              defaultValue={DEFAULT_V5_SPEECH_SPEED}
              resetLabel="恢复 V5 Turbo 默认语速"
              onSave={(value) => flow.saveSpeechSetting('v5Speed', value)}
            />
          )}
          <SpeechSliderCard
            title="句间停顿"
            description="调整语音片段之间的停顿时长"
            value={pause.value}
            defaultValue={defaultPauseSeconds}
            min={SPEECH_PAUSE_MIN_S}
            max={SPEECH_PAUSE_MAX_S}
            step={SPEECH_SLIDER_STEP}
            formatValue={(value) => `${value.toFixed(2)} 秒`}
            resetLabel="恢复默认句间停顿"
            defaultHint={`恢复默认（${defaultPauseSeconds.toFixed(2)} 秒）`}
            resetting={pause.resetting}
            problem={pause.problem}
            onChange={pause.change}
            onCancel={pause.cancel}
            onCommit={(next) => void pause.commit(next)}
            onReset={() => void pause.commit(defaultPauseSeconds, true)}
          />
          <SpeechChoice
            title="语音采样步数"
            hint="仅适用于 V4 声音模型。步数越少，生成越快。"
            options={
              SPEECH_SAMPLE_STEPS.includes(steps)
                ? SPEECH_SAMPLE_STEPS
                : [...SPEECH_SAMPLE_STEPS, steps]
            }
            value={steps}
            onSelect={saveSteps}
          />
        </div>
      </section>
      {startup && (
        <section aria-label="引擎与性能">
          <h3>引擎与性能</h3>
          <div className="settings-stack">
            <SwitchSetting
              checked={Boolean(startup.warmupOnStartup)}
              disabled={!startup}
              title="启动时预热语音"
              hint="启动后加载语音引擎，缩短首次合成等待"
              onChange={saveWarmup}
            />
            <SpeechChoice
              title="最多驻留语音模型"
              hint="设为 2 或 3 可保留多位角色的声音，减少小剧场换人时的加载。"
              options={[1, 2, 3]}
              value={startup.maxResidentModels}
              onSelect={saveResidentModels}
            />
            {appleSilicon && gsv && (
              <SpeechChoice
                title="语音推理设备"
                hint={DEVICE_HINTS[gsv.device] + '在引擎空闲后的下一次合成生效。'}
                options={DEVICE_OPTIONS}
                value={gsv.device}
                onSelect={saveDevice}
              />
            )}
            {gsv && (
              <SpeechChoice
                title="语音推理精度"
                hint={PRECISION_HINTS[gsv.device]}
                options={gsv.device === 'cuda' ? ['FP32', 'FP16'] : ['FP32']}
                value={gsv.precision === 'float16' ? 'FP16' : 'FP32'}
                onSelect={savePrecision}
              />
            )}
          </div>
        </section>
      )}
      <JapaneseReadings settings={settings} client={client} />
    </>
  )
}
