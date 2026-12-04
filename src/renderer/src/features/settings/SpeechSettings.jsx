import { useEffect, useId, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Slider } from '../../components/ui/slider.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import {
  DEFAULT_SPEECH_PAUSE_MS,
  DEFAULT_SPEECH_SPEED
} from '../../../../shared/contracts/speech.js'

const SPEECH_SAMPLE_STEPS = [4, 8, 16, 32]
const PRECISION_HINTS = {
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
  onCommit,
  onReset
}) {
  const isDefault = Math.abs(value - defaultValue) < 0.001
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

function SpeechSwitchCard({ checked, disabled, title, hint, onChange }) {
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState(null)
  const switchId = useId()
  const hintId = `${switchId}-hint`

  async function handleCheckedChange(nextChecked) {
    setSaving(true)
    setProblem(null)
    try {
      await onChange(nextChecked)
    } catch (error) {
      setProblem(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="settings-card settings-switch-card">
      <div className="settings-switch-row">
        <div className="settings-switch-copy">
          <label className="settings-switch-title" htmlFor={switchId}>
            {title}
          </label>
          <p id={hintId}>{hint}</p>
        </div>
        <Switch
          id={switchId}
          checked={checked}
          aria-describedby={hintId}
          disabled={disabled || saving}
          onCheckedChange={handleCheckedChange}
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

function SpeechChoice({ title, hint, options, value, onSelect }) {
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')

  async function select(choice) {
    setSaving(true)
    setProblem('')
    try {
      await onSelect(choice)
    } catch (error) {
      setProblem(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="settings-card settings-switch-card">
      <div className="settings-switch-row">
        <div className="settings-switch-copy">
          <h4>{title}</h4>
          <p>{hint}</p>
        </div>
        <div className="segmented-tabs settings-segment" role="group" aria-label={title}>
          {options.map((choice) => (
            <button
              type="button"
              key={choice}
              disabled={saving || options.length === 1}
              aria-pressed={value === choice}
              data-state={value === choice ? 'active' : 'inactive'}
              onClick={() => void select(choice)}
            >
              {choice}
            </button>
          ))}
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

/**
 * 语音合成（GPT-SoVITS）全局设置页，按「朗读与合成」与「引擎与性能」分组展示。
 * @param {{ settings: import('../../../../shared/contracts/settings.js').GlobalSettings | null, client: import('../../backend/client.js').BackendClient }} props 全局设置与后端客户端。
 * @returns {import('react').ReactElement | null} 语音合成设置视图。
 */
export function SpeechSettings({ settings, client }) {
  const speech = settings?.speech
  const [speed, setSpeed] = useState(() => speech?.speed ?? DEFAULT_SPEECH_SPEED)
  const [pauseSeconds, setPauseSeconds] = useState(
    () => (speech?.sentencePauseMs ?? DEFAULT_SPEECH_PAUSE_MS) / 1000
  )
  const [resettingField, setResettingField] = useState(null)
  const [problems, setProblems] = useState({ speed: null, pause: null })
  const pendingSpeedRef = useRef(0)
  const pendingPauseRef = useRef(0)
  const speedReqRef = useRef(0)
  const pauseReqRef = useRef(0)

  useEffect(() => {
    if (speech?.speed !== undefined && pendingSpeedRef.current === 0) setSpeed(speech.speed)
  }, [speech?.speed])

  useEffect(() => {
    if (speech?.sentencePauseMs !== undefined && pendingPauseRef.current === 0) {
      setPauseSeconds(speech.sentencePauseMs / 1000)
    }
  }, [speech?.sentencePauseMs])

  if (!speech) return null

  const startup = settings.speechStartup
  const gsv = startup?.gptSovits
  const steps = speech.sampling?.sampleSteps ?? 16
  const defaultPauseSeconds = DEFAULT_SPEECH_PAUSE_MS / 1000

  function saveSteps(sampleSteps) {
    const sampling = speech.sampling ?? { topK: 15, topP: 1, temperature: 1, seed: -1 }
    return client.settings.update(
      { speech: { sampling: { ...sampling, sampleSteps } } },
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

  async function saveSpeed(nextValue, isReset = false) {
    const rounded = roundTwoDecimals(nextValue)
    const requestId = ++speedReqRef.current
    pendingSpeedRef.current += 1
    setSpeed(rounded)
    if (isReset) setResettingField('speed')
    setProblems((current) => ({ ...current, speed: null }))
    try {
      await client.settings.update({ speech: { speed: rounded } })
    } catch (error) {
      if (speedReqRef.current === requestId) {
        setSpeed(speech.speed)
        setProblems((current) => ({ ...current, speed: error.message }))
      }
    } finally {
      pendingSpeedRef.current = Math.max(0, pendingSpeedRef.current - 1)
      if (isReset) setResettingField((current) => (current === 'speed' ? null : current))
    }
  }

  async function savePause(nextSeconds, isReset = false) {
    const roundedMs = Math.round(nextSeconds * 1000)
    const roundedSeconds = roundedMs / 1000
    const requestId = ++pauseReqRef.current
    pendingPauseRef.current += 1
    setPauseSeconds(roundedSeconds)
    if (isReset) setResettingField('pause')
    setProblems((current) => ({ ...current, pause: null }))
    try {
      await client.settings.update({ speech: { sentencePauseMs: roundedMs } })
    } catch (error) {
      if (pauseReqRef.current === requestId) {
        setPauseSeconds(speech.sentencePauseMs / 1000)
        setProblems((current) => ({ ...current, pause: error.message }))
      }
    } finally {
      pendingPauseRef.current = Math.max(0, pendingPauseRef.current - 1)
      if (isReset) setResettingField((current) => (current === 'pause' ? null : current))
    }
  }

  return (
    <>
      <section aria-label="朗读与合成">
        <h3>朗读与合成</h3>
        <div className="settings-stack">
          <SpeechSliderCard
            title="回复语速"
            description="用于单人对话和小剧场"
            value={speed}
            defaultValue={DEFAULT_SPEECH_SPEED}
            min={SPEECH_SPEED_MIN}
            max={SPEECH_SPEED_MAX}
            step={SPEECH_SLIDER_STEP}
            formatValue={(value) => `${value.toFixed(2)}×`}
            resetLabel="恢复默认语速"
            defaultHint={`恢复默认（${DEFAULT_SPEECH_SPEED.toFixed(2)}×）`}
            resetting={resettingField === 'speed'}
            problem={problems.speed}
            onChange={setSpeed}
            onCommit={(next) => void saveSpeed(next)}
            onReset={() => void saveSpeed(DEFAULT_SPEECH_SPEED, true)}
          />
          <SpeechSliderCard
            title="句间停顿"
            description="调整语音片段之间的停顿时长"
            value={pauseSeconds}
            defaultValue={defaultPauseSeconds}
            min={SPEECH_PAUSE_MIN_S}
            max={SPEECH_PAUSE_MAX_S}
            step={SPEECH_SLIDER_STEP}
            formatValue={(value) => `${value.toFixed(2)} 秒`}
            resetLabel="恢复默认句间停顿"
            defaultHint={`恢复默认（${defaultPauseSeconds.toFixed(2)} 秒）`}
            resetting={resettingField === 'pause'}
            problem={problems.pause}
            onChange={setPauseSeconds}
            onCommit={(next) => void savePause(next)}
            onReset={() => void savePause(defaultPauseSeconds, true)}
          />
          <SpeechChoice
            title="语音采样步数"
            hint="用于 v4 声音模型。步数越少，采样用时越短。"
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
            <SpeechSwitchCard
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
    </>
  )
}
