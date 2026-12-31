import { useMobileLayout } from '../../mobile/layout.js'
import { tapEnabled, previewTapSound } from '../../app/tap-feedback.js'
import { useSaveAction } from '../../components/ui/use-save-action.js'
import { Choice } from '../../components/ui/Choice.jsx'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Archive,
  FlaskConical,
  ChevronLeft,
  Bug,
  Cable,
  Download,
  HardDrive,
  Monitor,
  Gauge,
  Smartphone,
  RefreshCw,
  Volume2,
  X
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { QualitySettings } from './QualitySettings.jsx'
import { SwitchSetting } from './SwitchSetting.jsx'
import { platformHost } from '../../host/platform.js'
import { Connections } from './Connections.jsx'
import { Resources } from './Resources.jsx'
import { DownloadMirrors } from './DownloadMirrors.jsx'
import { BackgroundSettings } from './BackgroundSettings.jsx'
import { ApplicationUpdate } from './ApplicationUpdate.jsx'
import { ChatArchive } from '../home/ChatArchive.jsx'
import { FeedbackSettings } from './FeedbackSettings.jsx'
import { DeviceSettings } from './DeviceSettings.jsx'
import { CacheSettings } from './CacheSettings.jsx'
import { StoragePage } from './StoragePage.jsx'
import { SpeechSettings } from './SpeechSettings.jsx'
import { DiagnosticsSettings } from '../diagnostics/DiagnosticsSettings.jsx'
import { ExperimentSettings } from '../labs/ExperimentSettings.jsx'
import { LaboratoryPage } from '../labs/LaboratoryPage.jsx'
import { useLaboratory } from '../labs/context.js'
import './settings.css'

const coreSections = [
  { id: 'connections', name: '大模型连接', Icon: Cable },
  { id: 'resources', name: '资源管理', Icon: Download },
  { id: 'application', name: '应用', Icon: Monitor },
  { id: 'quality', name: '画质与性能', Icon: Gauge },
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

function ThemePreference() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'system')
  const { saving, problem, save } = useSaveAction(async (value) => {
    await platformHost().preferences.device.saveItem('theme', JSON.stringify(value))
    document.documentElement.dataset.theme = value
    setTheme(value)
  })
  return (
    <article className="settings-card settings-switch-card">
      <div className="settings-switch-row settings-reply-language-row">
        <div className="settings-switch-copy">
          <h4>界面主题</h4>
          <p>仅在这台设备上生效。</p>
        </div>
        <Choice
          segmented
          label="界面主题"
          value={theme}
          options={[
            { value: 'system', label: '跟随系统' },
            { value: 'light', label: '浅色' },
            { value: 'dark', label: '深色' }
          ]}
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

function TapPreferences() {
  const [stars, setStars] = useState(() => tapEnabled('tapStars'))
  const [sound, setSound] = useState(() => tapEnabled('tapSound'))
  const device = platformHost().preferences.device
  async function saveStars(value) {
    await device.saveItem('tapStars', JSON.stringify(value))
    setStars(value)
  }
  async function saveSound(value) {
    await device.saveItem('tapSound', JSON.stringify(value))
    setSound(value)
    if (value) previewTapSound()
  }
  return (
    <>
      <SwitchSetting
        title="点击星光"
        hint="轻触屏幕时显示星光特效。"
        checked={stars}
        onChange={saveStars}
      />
      <SwitchSetting
        title="按钮音效"
        hint="点击按钮时播放轻快音效。"
        checked={sound}
        onChange={saveSound}
      />
    </>
  )
}

function preferenceLabel(value) {
  if (typeof value !== 'boolean') return '暂无记录'
  return value ? '已开启' : '已关闭'
}

function ChatAndDisplayPreferences({ settings, client, focusReplyLanguage }) {
  if (!settings) return null
  return (
    <section aria-label="对话与显示">
      <h3>对话与显示</h3>
      <div className="settings-stack">
        <ThemePreference />
        <TapPreferences />
        {platformHost().computer?.offline ? (
          <article className="settings-card settings-stack">
            <h4>电脑上的设置</h4>
            <p>
              全局回复语言{' '}
              {REPLY_LANGUAGE_OPTIONS.find(
                (option) =>
                  option.language === settings.generation?.language &&
                  option.translationLanguage === settings.generation?.translationLanguage
              )?.label ?? '暂无记录'}
            </p>
            <p>侧边栏预览翻译 {preferenceLabel(settings.display?.preferChinesePreview)}</p>
            <p>显示模型思考 {preferenceLabel(settings.display?.showModelThinking)}</p>
            <small>连接电脑后可修改。</small>
          </article>
        ) : (
          <>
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
              hint="在侧边栏中优先显示翻译。"
            />
            <SwitchPreference
              settings={settings}
              section="display"
              client={client}
              setting="showModelThinking"
              title="显示模型思考内容"
              hint="在聊天记录中查看模型的思考。"
            />
          </>
        )}
      </div>
    </section>
  )
}

function Application({ settings, client, focusTarget, applicationUpdate }) {
  const { windowControls, feedback, updates, computer } = platformHost()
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
      {platformHost().alerts && (
        <section>
          <h3>通知</h3>
          <ReplyAlerts alerts={platformHost().alerts} />
        </section>
      )}
      {computer?.Updates && (
        <section>
          <h3>应用更新</h3>
          <computer.Updates webviewVersion={computer.webviewVersion} />
          {computer.legacy && <p>更新电脑端后即可同步离线舞台与记录。</p>}
        </section>
      )}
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
        remote={!windowControls}
        preferences={settings?.downloads}
        client={client}
        highlighted={highlightMirrors}
      />
      {windowControls && (
        <section aria-label="窗口行为">
          <h3>窗口行为与后台运行</h3>
          <div className="settings-stack">
            {state?.kind === 'configurable' && (
              <article className="settings-card settings-switch-card">
                <div className="settings-switch-row settings-reply-language-row">
                  <div className="settings-switch-copy">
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
              </article>
            )}
            {state?.kind === 'quit' && (
              <article className="settings-card">
                <p>关闭窗口时退出应用。</p>
              </article>
            )}
            {state && state.kind !== 'quit' && (
              <BackgroundSettings mac={state.kind === 'keep-running'} />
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
  downloads,
  onShowDownloads,
  onStorageDownloads,
  onAndroidDownload,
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
  const mobile = useMobileLayout()
  const [directory, setDirectory] = useState(entry.section === 'directory')
  const [section, setSection] = useState(
    initialSection === 'directory' ? 'connections' : initialSection
  )
  const sidebar = useRef(null)
  const [animateDirectory, setAnimateDirectory] = useState(false)
  function backToDirectory() {
    // 预览已把目录放在最终位置。保留本次入场方式，避免临时标记移除时启动第二次动画。
    setAnimateDirectory(!sidebar.current?.closest('[data-back-finishing]'))
    setDirectory(true)
    requestAnimationFrame(() =>
      sidebar.current?.querySelector('button[aria-current]')?.focus({ preventScroll: true })
    )
  }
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
  const { entries } = useLaboratory()
  const labSections = []
  if (entries.length) labSections.push({ id: 'labs', name: '实验室', Icon: FlaskConical })
  const detail = entries.find(
    ({ definition }) => definition.loadSettings && section === 'lab:' + definition.id
  )
  for (const { definition, active } of entries) {
    if (active && definition.loadSettings) {
      labSections.push({
        id: 'lab:' + definition.id,
        name: definition.title,
        Icon: definition.Icon
      })
    }
  }

  const detailId = detail?.definition.id
  const content = useRef(null)
  const returnButton = useRef(null)
  const origin = useRef(null)
  function openExperiment(id) {
    origin.current = { id, scroll: content.current.scrollTop }
    setSection('lab:' + id)
  }
  function returnToLabs() {
    setSection('labs')
  }
  useLayoutEffect(() => {
    if (!detailId) {
      const previous = origin.current
      origin.current = null
      if (section === 'labs' && previous) {
        const area = content.current
        const target = area.querySelector('[data-lab-configure="' + previous.id + '"]')
        if (previous.scroll !== null) area.scrollTop = previous.scroll
        target?.focus({ preventScroll: previous.scroll !== null })
      }
      return
    }
    const back = returnButton.current
    if (origin.current?.id === detailId) back.focus({ preventScroll: true })
    else origin.current = { id: detailId, scroll: null }
    function escape(event) {
      event.preventDefault()
      returnToLabs()
    }
    back.addEventListener('dialog-escape', escape)
    return () => back.removeEventListener('dialog-escape', escape)
  }, [section, detailId])

  useLayoutEffect(() => {
    if (!mobile || directory || detailId || !menuContainer) return
    const button = menuContainer.querySelector('.mobile-settings-back')
    function escape(event) {
      event.preventDefault()
      backToDirectory()
    }
    button.addEventListener('dialog-escape', escape)
    return () => button.removeEventListener('dialog-escape', escape)
  }, [detailId, directory, mobile, menuContainer])

  const diagnosticSections = diagEnabled
    ? [{ id: 'diagnostics', name: '开发者诊断', Icon: Bug }]
    : []
  const storageAvailable = Boolean(platformHost().localAdministration?.storage)
  const resourceCache = platformHost().resourceCache
  const StageStorage = platformHost().offline?.Storage
  const offline = !!platformHost().offline && !setupState.connected
  const visibleCore = coreSections
    .filter((item) => !offline || ['application', 'quality', 'storage'].includes(item.id))
    .filter((item) => item.id !== 'storage' || storageAvailable || resourceCache)
  if (platformHost().localAdministration?.devices)
    visibleCore.push({ id: 'devices', name: '连接设备', Icon: Smartphone })
  const allVisibleSections = [
    ...visibleCore,
    ...(offline ? [] : [...extensionSections, ...labSections, ...diagnosticSections])
  ]
  // 未运行的实验也能从卡片进入，侧栏仍高亮实验室。
  const selected = allVisibleSections.find((item) => item.id === section)
  const effectiveSection = detail ? section : (selected?.id ?? 'application')
  const selectedNav = detail && !detail.active ? 'labs' : effectiveSection
  const title = detail?.definition.title ?? selected?.name ?? '应用'
  useEffect(() => {
    if (effectiveSection === 'resources') void setup.refreshManagedCatalog()
  }, [effectiveSection, setup])
  function checkUpdates() {
    void setup.refreshManagedCatalog({ force: true })
  }
  const checkLabel = setupState?.managedCatalogChecking ? '正在检查…' : '检查更新'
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
    setDirectory(false)
    if (id !== 'application') setApplicationTarget(undefined)
    setSection(id)
  }
  function renderNavButton({ id, name, Icon }) {
    return (
      <button
        type="button"
        key={id}
        aria-current={selectedNav === id ? 'page' : undefined}
        onClick={() => handleSelectSection(id)}
      >
        <Icon size={17} />
        {name}
      </button>
    )
  }
  return (
    <div className="settings-layout" ref={setMenuContainer}>
      <aside
        className="settings-sidebar"
        ref={sidebar}
        hidden={mobile && !directory}
        data-enter={(directory && animateDirectory) || undefined}
      >
        {mobile && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭设置目录"
            className="mobile-directory-close"
            onClick={onClose}
          >
            <X />
          </Button>
        )}
        <h1 tabIndex={-1} data-dialog-focus={!mobile || directory ? true : undefined}>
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
          {labSections.length > 0 && (
            <div className="settings-nav-group" role="group" aria-label="实验性功能">
              <span className="settings-nav-heading" aria-hidden="true">
                实验性功能
              </span>
              {labSections.map(renderNavButton)}
            </div>
          )}
          {diagnosticSections.length > 0 && (
            <div className="settings-nav-group">{diagnosticSections.map(renderNavButton)}</div>
          )}
        </nav>
      </aside>
      <section className="settings-main" hidden={mobile && directory} aria-label={title}>
        <header className="settings-topbar">
          {mobile && !directory && !detail && (
            <Button
              className="mobile-settings-back"
              data-dialog-escape=""
              data-dialog-focus
              variant="ghost"
              size="icon"
              aria-label="返回设置目录"
              onClick={backToDirectory}
            >
              <ChevronLeft />
            </Button>
          )}
          {detail && (
            <Button
              ref={returnButton}
              data-dialog-escape=""
              variant="ghost"
              size="sm"
              aria-label="返回实验室"
              onClick={returnToLabs}
            >
              <ChevronLeft size={16} />
              实验室
            </Button>
          )}
          <h2>{title}</h2>
          {effectiveSection === 'resources' && onShowDownloads && (
            <Button
              className="settings-topbar-action"
              size="sm"
              variant="ghost"
              aria-label={
                downloads.count > 0 ? '下载中心，' + downloads.count + ' 项任务' : '下载中心'
              }
              onClick={onShowDownloads}
            >
              <Download size={14} />
              <span className="settings-action-label">下载中心</span>
              {downloads.count > 0 && (
                <span className="settings-download-count">{downloads.count}</span>
              )}
            </Button>
          )}
          {effectiveSection === 'resources' && (
            <Button
              className="settings-topbar-action"
              variant="ghost"
              size="sm"
              aria-label={checkLabel}
              aria-busy={setupState.managedCatalogChecking}
              disabled={setupState.managedCatalogChecking}
              onClick={checkUpdates}
            >
              <RefreshCw size={14} />
              <span className="settings-action-label">{checkLabel}</span>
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
        <div
          className="settings-content"
          data-section={effectiveSection}
          key={effectiveSection}
          ref={content}
        >
          {effectiveSection === 'labs' && <LaboratoryPage onConfigure={openExperiment} />}
          {detail && <ExperimentSettings entry={detail} />}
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
              downloads={downloads}
              onManageStorage={storageAvailable ? openStorage : undefined}
              onOpenSpeechSettings={openSpeechSettings}
              onManageCharacter={onManageStoredCharacter}
              setupState={setupState}
              setup={setup}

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
          {effectiveSection === 'quality' && <QualitySettings />}
          {effectiveSection === 'devices' && (
            <DeviceSettings onAndroidDownload={onAndroidDownload} />
          )}
          {effectiveSection === 'storage' &&
            !storageAvailable &&
            resourceCache &&
            (StageStorage ? (
              <StageStorage offline={offline} />
            ) : (
              <CacheSettings cache={resourceCache} />
            ))}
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
            <SpeechSettings
              settings={state.settings}
              client={client}
              flow={flow}
              appleSilicon={setupState.features.appleSilicon}
            />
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

function ReplyAlerts({ alerts }) {
  const enabled = useSyncExternalStore(alerts.subscribe, alerts.get)
  const [denied, setDenied] = useState(false)
  async function change(next) {
    const granted = await alerts.set(next)
    setDenied(next && !granted)
  }
  return (
    <>
      <SwitchSetting
        title="后台回复通知"
        hint="应用在后台时，收到新回复后提醒。"
        checked={enabled}
        onChange={change}
      />
      {denied && !enabled && (
        <Button variant="link" onClick={alerts.settings}>
          请在系统设置中允许通知
        </Button>
      )}
    </>
  )
}
