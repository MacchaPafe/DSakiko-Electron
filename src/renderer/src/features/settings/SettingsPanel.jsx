import { useEffect, useId, useRef, useState } from 'react'
import {
  Archive,
  Bug,
  Cable,
  Download,
  HardDrive,
  Monitor,
  RefreshCw,
  RotateCcw,
  X
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Slider } from '../../components/ui/slider.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import {
  DEFAULT_SPEECH_PAUSE_MS,
  DEFAULT_SPEECH_SPEED
} from '../../../../shared/contracts/speech.js'
import { desktopHost } from '../../host/desktop.js'
import { Connections } from './Connections.jsx'
import { Resources } from './Resources.jsx'
import { DownloadMirrors } from './DownloadMirrors.jsx'
import { ApplicationUpdate } from './ApplicationUpdate.jsx'
import { ChatArchive } from '../home/ChatArchive.jsx'
import { FeedbackSettings } from './FeedbackSettings.jsx'
import { StoragePage } from './StoragePage.jsx'
import { DiagnosticsSettings } from '../diagnostics/DiagnosticsSettings.jsx'
import './settings.css'

const sections = [
  { id: 'connections', name: '大模型连接', Icon: Cable },
  { id: 'resources', name: '附加资源下载', Icon: Download },
  { id: 'application', name: '应用', Icon: Monitor },
  { id: 'storage', name: '存储空间', Icon: HardDrive },
  { id: 'archive', name: '对话导入 / 导出', Icon: Archive }
]

const SPEECH_SPEED_MIN = 0.6
const SPEECH_SPEED_MAX = 1.4
const SPEECH_PAUSE_MIN_S = 0.1
const SPEECH_PAUSE_MAX_S = 0.8
const SPEECH_SLIDER_STEP = 0.05

const WINDOW_CLOSE_OPTIONS = [
  { value: 'tray', label: '缩小到托盘' },
  { value: 'quit', label: '退出程序' }
]
const REPLY_LANGUAGE_OPTIONS = [
  { language: 'Japanese', translationLanguage: 'Chinese', label: '日语＋中文翻译' },
  { language: 'Chinese', translationLanguage: null, label: '全中文' }
]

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

function DisplayPreference({ display, client, setting, title, hint }) {
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState(null)
  const switchId = useId()
  const hintId = `${switchId}-hint`
  const checked = display?.[setting] ?? true

  async function handleCheckedChange(nextChecked) {
    setSaving(true)
    setProblem(null)
    try {
      await client.settings.update({ display: { [setting]: nextChecked } })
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
          disabled={!display || saving}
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

function ReplyLanguagePreference({ generation, client, focused }) {
  const titleId = useId()
  const hintId = useId()
  const heading = useRef(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState(null)

  useEffect(() => {
    if (focused) {
      // 原生对话框打开时会先设置焦点，此时再定位到命令指定的设置项。
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'center' })
    }
  }, [focused])

  async function selectLanguage(language, translationLanguage) {
    if (generation.language === language && generation.translationLanguage === translationLanguage)
      return
    setSaving(true)
    setProblem(null)
    try {
      // 两个字段一起提交，避免新轮次读到中文台词配中文翻译的中间状态。
      await client.settings.update({ generation: { language, translationLanguage } })
    } catch (error) {
      setProblem(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="settings-card settings-switch-card">
      <div className="settings-switch-row settings-reply-language-row">
        <div className="settings-switch-copy">
          <h4 id={titleId} tabIndex={-1} ref={heading} data-dialog-focus={focused || undefined}>
            全局回复语言
          </h4>
          <p id={hintId}>从下一轮起应用到所有对话。</p>
        </div>
        <div
          className="segmented-tabs settings-segment"
          role="group"
          aria-labelledby={titleId}
          aria-describedby={hintId}
        >
          {REPLY_LANGUAGE_OPTIONS.map(({ language, translationLanguage, label }) => {
            const active =
              generation.language === language &&
              (language === 'Chinese' || generation.translationLanguage === translationLanguage)
            return (
              <button
                key={language}
                type="button"
                data-state={active ? 'active' : 'inactive'}
                aria-pressed={active}
                disabled={saving}
                onClick={() => void selectLanguage(language, translationLanguage)}
              >
                {label}
              </button>
            )
          })}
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

function Preferences({ settings, client, focusReplyLanguage }) {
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

  const defaultPauseSeconds = DEFAULT_SPEECH_PAUSE_MS / 1000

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
    <section aria-label="偏好">
      <h3>偏好</h3>
      <div className="settings-stack">
        {settings.generation && (
          <ReplyLanguagePreference
            generation={settings.generation}
            client={client}
            focused={focusReplyLanguage}
          />
        )}
        <DisplayPreference
          display={settings.display}
          client={client}
          setting="preferChinesePreview"
          title="侧边栏预览翻译"
          hint="开启时优先显示翻译，关闭后显示原文。"
        />
        <DisplayPreference
          display={settings.display}
          client={client}
          setting="showModelThinking"
          title="显示模型思考内容"
          hint="在聊天记录中查看模型的思考。"
        />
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
      </div>
    </section>
  )
}

function Application({ settings, client, focusTarget, applicationUpdate }) {
  const [state, setState] = useState(null)
  const [problem, setProblem] = useState(null)
  const [saving, setSaving] = useState(false)
  const closeBehaviorTitleId = useId()
  const closeBehaviorHintId = useId()
  const [highlightMirrors, setHighlightMirrors] = useState(() => focusTarget === 'mirrors')
  const mirrorsRef = useRef(null)
  const highlightTimerRef = useRef(null)

  function scheduleHighlightClear() {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = setTimeout(() => setHighlightMirrors(false), 2400)
  }

  function focusMirrorsSection() {
    mirrorsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    setHighlightMirrors(true)
    scheduleHighlightClear()
  }

  useEffect(() => {
    if (focusTarget === 'mirrors') {
      mirrorsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      scheduleHighlightClear()
    }
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    }
  }, [focusTarget])

  useEffect(() => {
    let current = true
    const host = desktopHost()
    async function load() {
      try {
        const { platform } = await host.getRuntimeInfo()
        const behavior = platform === 'win32' ? await host.getWindowCloseBehavior() : null
        if (current) setState({ platform, behavior })
      } catch (error) {
        if (current) setProblem(error.message)
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [])
  async function handleCloseBehaviorChange(value) {
    if (value === state.behavior) return
    setSaving(true)
    setProblem(null)
    try {
      const behavior = await desktopHost().setWindowCloseBehavior(value)
      setState((current) => ({ ...current, behavior }))
    } catch (error) {
      setProblem(error.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <ApplicationUpdate
        preferences={settings?.downloads}
        client={client}
        diagnosticsEnabled={Boolean(settings?.diagnostics?.enabled)}
        onMirrors={focusMirrorsSection}
        updateState={applicationUpdate}
        focus={focusTarget === 'update'}
      />
      <DownloadMirrors
        ref={mirrorsRef}
        preferences={settings?.downloads}
        client={client}
        highlighted={highlightMirrors}
      />
      <section aria-label="窗口行为">
        <h3>窗口行为</h3>
        <div className="settings-card settings-window-card">
          {state?.platform === 'win32' ? (
            <div className="settings-switch-row">
              <div>
                <h4 id={closeBehaviorTitleId}>关闭窗口时</h4>
                {!state.behavior && <p id={closeBehaviorHintId}>首次关闭时询问</p>}
              </div>
              <div
                className="segmented-tabs settings-segment"
                role="group"
                aria-labelledby={closeBehaviorTitleId}
                aria-describedby={state.behavior ? undefined : closeBehaviorHintId}
              >
                {WINDOW_CLOSE_OPTIONS.map(({ value, label }) => {
                  const active = state.behavior === value
                  return (
                    <button
                      key={value}
                      type="button"
                      data-state={active ? 'active' : 'inactive'}
                      aria-pressed={active}
                      disabled={saving}
                      onClick={() => handleCloseBehaviorChange(value)}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            state && (
              <div>
                <h4>关闭窗口时</h4>
                {state.platform === 'darwin' ? (
                  <p>按照 macOS 规范，关闭窗口时，应用将继续运行。请按 ⌘Q 退出应用。</p>
                ) : (
                  <p>退出应用。</p>
                )}
              </div>
            )
          )}
          {!state && !problem && (
            <p className="settings-status-delayed" role="status">
              正在读取窗口偏好…
            </p>
          )}
          {problem && (
            <p className="settings-error" role="alert">
              {problem}
            </p>
          )}
        </div>
      </section>
      <Preferences
        settings={settings}
        client={client}
        focusReplyLanguage={focusTarget === 'reply-language'}
      />
      <FeedbackSettings focus={focusTarget === 'feedback'} />
    </>
  )
}

/** @param {object} props 设置入口、主页业务和后台任务。 @returns {import('react').ReactElement} 共享浮窗中的设置视图。 */
export function SettingsPanel({
  entry,
  client,
  flow,
  state,
  applicationUpdate,
  setup,
  setupState,
  onClose,
  onDownload,
  onShowDownloads,
  onStorageDownloads,
  onManageStoredCharacter,
  realScenarios
}) {
  const isApplicationAlias = entry.section === 'mirrors' || entry.section === 'feedback'
  const initialSection = isApplicationAlias ? 'application' : entry.section
  let initialApplicationTarget
  if (isApplicationAlias) initialApplicationTarget = entry.section
  else if (entry.section === 'application') initialApplicationTarget = entry.target
  const [section, setSection] = useState(initialSection)
  const [resourceTarget, setResourceTarget] = useState(entry.target)
  const [applicationTarget, setApplicationTarget] = useState(initialApplicationTarget)
  const [menuContainer, setMenuContainer] = useState(null)
  const [diagEnabled, setDiagEnabled] = useState(Boolean(state.settings?.diagnostics?.enabled))
  useEffect(() => {
    let cancelled = false
    client.diagnostics
      .getState()
      .then((info) => {
        if (cancelled) return
        setDiagEnabled(Boolean(info?.enabled))
        if (!info?.enabled) {
          setSection((current) => (current === 'diagnostics' ? 'application' : current))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [client, state.settings?.diagnostics?.enabled])
  const visibleSections = diagEnabled
    ? [...sections, { id: 'diagnostics', name: '开发者诊断', Icon: Bug }]
    : sections
  const title = visibleSections.find((item) => item.id === section)?.name
  useEffect(() => {
    if (section === 'resources') void setup.refreshManagedCatalog()
  }, [section, setup])
  function checkUpdates() {
    void setup.refreshManagedCatalog({ force: true })
  }
  function showInstallation(kind) {
    setResourceTarget(kind)
    setSection('resources')
  }
  function openStorage() {
    setSection('storage')
  }
  function handleSelectSection(id) {
    if (id !== 'application') setApplicationTarget(undefined)
    setSection(id)
  }
  return (
    <div className="settings-layout" ref={setMenuContainer}>
      <aside className="settings-sidebar">
        <h1 tabIndex={-1} data-dialog-focus>
          设置
        </h1>
        <nav aria-label="设置分类">
          {visibleSections.map(({ id, name, Icon }) => (
            <button
              type="button"
              key={id}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => handleSelectSection(id)}
            >
              <Icon size={17} />
              {name}
            </button>
          ))}
        </nav>
      </aside>
      <section className="settings-main" aria-label={title}>
        <header className="settings-topbar">
          <h2>{title}</h2>
          {section === 'resources' && (
            <Button
              variant="ghost"
              size="sm"
              disabled={setupState.managedCatalogChecking}
              onClick={checkUpdates}
            >
              <RefreshCw size={14} />
              {setupState.managedCatalogChecking ? '正在检查…' : '检查更新'}
            </Button>
          )}
          <Button
            className="settings-dismiss"
            size="icon"
            variant="ghost"
            onClick={onClose}
            aria-label="关闭设置"
          >
            <X />
          </Button>
        </header>
        <div className="settings-content" key={section}>
          {section === 'connections' && (
            <Connections
              client={client}
              connections={state.connections}
              refresh={() => flow.refresh()}
            />
          )}
          {section === 'resources' && (
            <Resources
              client={client}
              target={resourceTarget}
              onDownload={onDownload}
              onManageStorage={openStorage}
              onManageCharacter={onManageStoredCharacter}
              setupState={setupState}
              setup={setup}
              onShowDownloads={onShowDownloads}
              menuContainer={menuContainer}
            />
          )}
          {section === 'application' && (
            <Application
              settings={state.settings}
              client={client}
              focusTarget={applicationTarget}
              applicationUpdate={applicationUpdate}
            />
          )}
          {section === 'storage' && (
            <StoragePage
              client={client}
              flow={flow}
              characters={state.characters}
              setup={setup}
              onDownloads={onStorageDownloads}
              onInstall={showInstallation}
              onManageCharacter={onManageStoredCharacter}
            />
          )}
          {section === 'archive' && (
            <ChatArchive
              client={client}
              flow={flow}
              chats={state.chats}
              characters={state.characters}
              currentId={state.target.chatId}
            />
          )}
          {section === 'diagnostics' && diagEnabled && (
            <DiagnosticsSettings
              client={client}
              settings={state.settings}
              chats={state.chats}
              currentChatId={state.target.chatId}
              realScenarios={realScenarios}
              onOpenChat={async (chatId, characterId) => {
                await flow.refreshChats()
                flow.select({ characterId, chatId, tab: 'single-character' })
                onClose()
              }}
            />
          )}
        </div>
      </section>
    </div>
  )
}
