import { useSaveAction } from '../../components/ui/use-save-action.js'
import { Choice } from '../../components/ui/Choice.jsx'
import { useEffect, useId, useRef, useState } from 'react'
import {
  Archive,
  Bug,
  Cable,
  Download,
  HardDrive,
  Monitor,
  Smartphone,
  RefreshCw,
  Volume2,
  X
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { SwitchSetting } from './SwitchSetting.jsx'
import { platformHost } from '../../host/platform.js'
import { Connections } from './Connections.jsx'
import { Resources } from './Resources.jsx'
import { DownloadMirrors } from './DownloadMirrors.jsx'
import { ApplicationUpdate } from './ApplicationUpdate.jsx'
import { ChatArchive } from '../home/ChatArchive.jsx'
import { FeedbackSettings } from './FeedbackSettings.jsx'
import { DeviceSettings } from './DeviceSettings.jsx'
import { CacheSettings } from './CacheSettings.jsx'
import { StoragePage } from './StoragePage.jsx'
import { SpeechSettings } from './SpeechSettings.jsx'
import { DiagnosticsSettings } from '../diagnostics/DiagnosticsSettings.jsx'
import './settings.css'

const coreSections = [
  { id: 'connections', name: '大模型连接', Icon: Cable },
  { id: 'resources', name: '附加资源下载', Icon: Download },
  { id: 'application', name: '应用', Icon: Monitor },
  { id: 'storage', name: '存储空间', Icon: HardDrive },
  { id: 'archive', name: '对话导入 / 导出', Icon: Archive }
]

const WINDOW_CLOSE_OPTIONS = [
  { value: 'tray', label: '缩小到托盘' },
  { value: 'quit', label: '退出程序' }
]
const REPLY_LANGUAGE_OPTIONS = [
  { language: 'Japanese', translationLanguage: 'Chinese', label: '日语＋中文翻译' },
  { language: 'Chinese', translationLanguage: null, label: '全中文' }
]

function SwitchPreference({ settings, section, client, setting, title, hint }) {
  const checked = settings[section]?.[setting] ?? section === 'display'
  function change(next) {
    return client.settings.update({ [section]: { [setting]: next } })
  }
  return (
    <SwitchSetting
      title={title}
      hint={hint}
      checked={checked}
      disabled={!settings[section]}
      onChange={change}
    />
  )
}

function ReplyLanguagePreference({ generation, client, focused }) {
  const titleId = useId()
  const hintId = useId()
  const heading = useRef(null)
  const { saving, problem, save } = useSaveAction(selectLanguage)

  useEffect(() => {
    if (focused) {
      // 原生对话框打开时会先设置焦点，此时再定位到命令指定的设置项。
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'center' })
    }
  }, [focused])

  const selectedLanguage = REPLY_LANGUAGE_OPTIONS.find(
    ({ language, translationLanguage }) =>
      generation.language === language &&
      (language === 'Chinese' || generation.translationLanguage === translationLanguage)
  )
  async function selectLanguage(language) {
    const { translationLanguage } = REPLY_LANGUAGE_OPTIONS.find(
      (option) => option.language === language
    )
    if (generation.language === language && generation.translationLanguage === translationLanguage)
      return
    // 两个字段一起提交，避免新轮次读到中文台词配中文翻译的中间状态。
    await client.settings.update({ generation: { language, translationLanguage } })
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
        <Choice
          segmented
          label="全局回复语言"
          describedBy={hintId}
          value={selectedLanguage?.language}
          options={REPLY_LANGUAGE_OPTIONS.map(({ language, label }) => ({
            value: language,
            label
          }))}
          disabled={saving}
          onChange={save}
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

function ChatAndDisplayPreferences({ settings, client, focusReplyLanguage }) {
  if (!settings) return null
  return (
    <section aria-label="对话与显示">
      <h3>对话与显示</h3>
      <div className="settings-stack">
        {settings.generation && (
          <ReplyLanguagePreference
            generation={settings.generation}
            client={client}
            focused={focusReplyLanguage}
          />
        )}
        <SwitchPreference
          settings={settings}
          section="display"
          client={client}
          setting="preferChinesePreview"
          title="侧边栏预览翻译"
          hint="开启时优先显示翻译，关闭后显示原文。"
        />
        <SwitchPreference
          settings={settings}
          section="display"
          client={client}
          setting="showModelThinking"
          title="显示模型思考内容"
          hint="在聊天记录中查看模型的思考。"
        />
      </div>
    </section>
  )
}

function Application({ settings, client, focusTarget, applicationUpdate }) {
  const { windowControls, feedback, updates } = platformHost()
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
    if (!windowControls) return
    async function load() {
      try {
        const policy = await windowControls.getClosePolicy()
        if (current) setState(policy)
      } catch (error) {
        if (current) setProblem(error.message)
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [windowControls])
  async function handleCloseBehaviorChange(value) {
    if (value === state.behavior) return
    setSaving(true)
    setProblem(null)
    try {
      const behavior = await platformHost().windowControls.setCloseBehavior(value)
      setState((current) => ({ ...current, behavior }))
    } catch (error) {
      setProblem(error.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      {updates && (
        <ApplicationUpdate
          preferences={settings?.downloads}
          client={client}
          diagnosticsEnabled={Boolean(settings?.diagnostics?.enabled)}
          onMirrors={focusMirrorsSection}
          updateState={applicationUpdate}
          focus={focusTarget === 'update'}
        />
      )}
      <DownloadMirrors
        ref={mirrorsRef}
        preferences={settings?.downloads}
        client={client}
        highlighted={highlightMirrors}
      />
      {windowControls && (
        <section aria-label="窗口行为">
          <h3>窗口行为</h3>
          <div className="settings-card settings-window-card">
            {state?.kind === 'configurable' ? (
              <div className="settings-switch-row">
                <div>
                  <h4 id={closeBehaviorTitleId}>关闭窗口时</h4>
                  {!state.behavior && <p id={closeBehaviorHintId}>首次关闭时询问</p>}
                </div>
                <Choice
                  segmented
                  label="关闭窗口时"
                  describedBy={state.behavior ? undefined : closeBehaviorHintId}
                  options={WINDOW_CLOSE_OPTIONS}
                  value={state.behavior}
                  disabled={saving}
                  onChange={handleCloseBehaviorChange}
                />
              </div>
            ) : (
              state && (
                <div>
                  <h4>关闭窗口时</h4>
                  {state.kind === 'keep-running' ? (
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
      )}
      <ChatAndDisplayPreferences
        settings={settings}
        client={client}
        focusReplyLanguage={focusTarget === 'reply-language'}
      />
      {feedback && <FeedbackSettings focus={focusTarget === 'feedback'} />}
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
  const gsvReady = setupState?.features?.gsvReady === true
  const isApplicationAlias = entry.section === 'mirrors' || entry.section === 'feedback'
  let initialSection = isApplicationAlias ? 'application' : entry.section
  if (initialSection === 'speech' && setupState?.features && !gsvReady) {
    initialSection = 'application'
  }
  let initialApplicationTarget
  if (isApplicationAlias) initialApplicationTarget = entry.section
  else if (entry.section === 'application') initialApplicationTarget = entry.target
  const [section, setSection] = useState(initialSection)
  const [resourceTarget, setResourceTarget] = useState(entry.target)
  const [applicationTarget, setApplicationTarget] = useState(initialApplicationTarget)
  const [menuContainer, setMenuContainer] = useState(null)
  const [diagEnabled, setDiagEnabled] = useState(Boolean(state.settings?.diagnostics?.enabled))
  useEffect(() => {
    if (setupState?.features == null) void setup.refreshFeatures?.()
  }, [setup, setupState?.features])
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
  const extensionSections = gsvReady ? [{ id: 'speech', name: '语音合成', Icon: Volume2 }] : []
  const diagnosticSections = diagEnabled
    ? [{ id: 'diagnostics', name: '开发者诊断', Icon: Bug }]
    : []
  const storageAvailable = Boolean(platformHost().localAdministration?.storage)
  const resourceCache = platformHost().resourceCache
  const visibleCore = coreSections.filter(
    (item) => item.id !== 'storage' || storageAvailable || resourceCache
  )
  if (platformHost().localAdministration?.devices)
    visibleCore.push({ id: 'devices', name: '连接设备', Icon: Smartphone })
  const allVisibleSections = [...visibleCore, ...extensionSections, ...diagnosticSections]
  const effectiveSection = allVisibleSections.some((item) => item.id === section)
    ? section
    : 'application'
  const title = allVisibleSections.find((item) => item.id === effectiveSection)?.name
  useEffect(() => {
    if (effectiveSection === 'resources') void setup.refreshManagedCatalog()
  }, [effectiveSection, setup])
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
  function openSpeechSettings() {
    setApplicationTarget(undefined)
    setSection('speech')
  }
  function handleSelectSection(id) {
    if (id !== 'application') setApplicationTarget(undefined)
    setSection(id)
  }
  function renderNavButton({ id, name, Icon }) {
    return (
      <button
        type="button"
        key={id}
        aria-current={effectiveSection === id ? 'page' : undefined}
        onClick={() => handleSelectSection(id)}
      >
        <Icon size={17} />
        {name}
      </button>
    )
  }
  return (
    <div className="settings-layout" ref={setMenuContainer}>
      <aside className="settings-sidebar">
        <h1 tabIndex={-1} data-dialog-focus>
          设置
        </h1>
        <nav aria-label="设置分类">
          <div className="settings-nav-section">{visibleCore.map(renderNavButton)}</div>
          {extensionSections.length > 0 && (
            <div className="settings-nav-group" role="group" aria-label="扩展功能">
              <span className="settings-nav-heading" aria-hidden="true">
                扩展功能
              </span>
              {extensionSections.map(renderNavButton)}
            </div>
          )}
          {diagnosticSections.length > 0 && (
            <div className="settings-nav-group">{diagnosticSections.map(renderNavButton)}</div>
          )}
        </nav>
      </aside>
      <section className="settings-main" aria-label={title}>
        <header className="settings-topbar">
          <h2>{title}</h2>
          {effectiveSection === 'resources' && (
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
        <div className="settings-content" key={effectiveSection}>
          {effectiveSection === 'connections' && (
            <Connections
              client={client}
              connections={state.connections}
              refresh={() => flow.refresh()}
            />
          )}
          {effectiveSection === 'resources' && (
            <Resources
              client={client}
              target={resourceTarget}
              gsvReady={gsvReady}
              onDownload={onDownload}
              onManageStorage={storageAvailable ? openStorage : undefined}
              onOpenSpeechSettings={openSpeechSettings}
              onManageCharacter={onManageStoredCharacter}
              setupState={setupState}
              setup={setup}
              onShowDownloads={onShowDownloads}
              menuContainer={menuContainer}
            />
          )}
          {effectiveSection === 'application' && (
            <Application
              settings={state.settings}
              client={client}
              focusTarget={applicationTarget}
              applicationUpdate={applicationUpdate}
            />
          )}
          {effectiveSection === 'devices' && <DeviceSettings />}
          {effectiveSection === 'storage' && !storageAvailable && resourceCache && (
            <CacheSettings cache={resourceCache} />
          )}
          {effectiveSection === 'storage' && storageAvailable && (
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
          {effectiveSection === 'archive' && (
            <ChatArchive
              client={client}
              flow={flow}
              chats={state.chats}
              characters={state.characters}
              currentId={state.target.chatId}
            />
          )}
          {effectiveSection === 'speech' && gsvReady && (
            <SpeechSettings settings={state.settings} client={client} flow={flow} />
          )}
          {effectiveSection === 'diagnostics' && diagEnabled && (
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
