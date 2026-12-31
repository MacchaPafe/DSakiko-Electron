import { useLookUndo } from './use-look-undo.js'
import { NetworkLabel, StageWait } from './StageFeedback.jsx'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { flushSync } from 'react-dom'
import {
  Clapperboard,
  SlidersHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Plus,
  Settings,
  Theater,
  Users
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { DialogNavigator } from '../../components/ui/DialogNavigator.jsx'
import { Tabs, TabList, Tab, TabPanel } from '../../components/ui/segmented-tabs.jsx'
import { useDialogNavigation } from '../../components/ui/use-dialog-navigation.js'
import { isReplayableDialogue, lastDialogueEntry } from '../../../../shared/chat-history.js'
import { platformHost } from '../../host/platform.js'
import { HomeFlow, hasConnection, inputKey, selectedModel } from './home-flow.js'
import { diagnosticCommands } from '../diagnostics/diagnostic-commands.js'
import { FakeScenarioSelect } from '../diagnostics/FakeScenarioSelect.jsx'
import { useHomeStage } from './use-home-stage.js'
import { resolveTheatreStageState } from './theatre-stage.js'
import { TheatreActions, TheatreSetup } from './TheatreSetup.jsx'
import { TheatrePositions } from './TheatrePositions.jsx'
import { StageBackdrop, StageBackgroundPreview, StageResources } from './BackgroundGallery.jsx'
import { StoryCaption, StoryRail, StoryLog } from './StoryStage.jsx'
import { useMobileLayout, requestStoryDisplay } from '../../mobile/layout.js'
import { useMobileBack } from '../../mobile/use-mobile-back.js'
import { useMobileSheet } from '../../mobile/use-mobile-sheet.js'
import { useMobileCamera } from '../../mobile/camera.js'
import { StageMuteButton } from './StageMuteButton.jsx'
import { useStageShortcuts } from './use-stage-shortcuts.js'
import { StageToolbar } from './StageToolbar.jsx'
import { ThinkingConflict } from './ToolControls.jsx'
import { InteractionCards } from './InteractionCards.jsx'
import { useActiveInteraction } from './use-active-interaction.js'
import { useRevealClock } from './use-reveal-clock.js'
import { pendingReminders } from '../../../../shared/reminders.js'
import { ReminderBell } from './Reminders.jsx'
import { HistoryPanel } from './HistoryPanel.jsx'
import { NoticeStack } from './NoticeStack.jsx'
import { DownloadButton, UpdateButton } from './UpdateButton.jsx'
import { DownloadCenter } from './DownloadCenter.jsx'
import { useDownloadJobs } from './download-jobs.js'
import { DeleteDialog } from './DeleteDialog.jsx'
import { chatCommands } from './chat-commands.js'
import { CharacterManager } from '../characters/CharacterManager.jsx'
import { IdentityButton, PersonaPicker } from '../personas/PersonaPicker.jsx'
import { OutfitManager } from './OutfitManager.jsx'
import { VoiceInstallDialog } from './VoiceInput.jsx'
import { AndroidDownload } from '../settings/AndroidDownload.jsx'
import { SettingsPanel } from '../settings/SettingsPanel.jsx'
import { useApplicationUpdate } from '../settings/use-application-update.js'
import { ComposerDiagnosticsMenu, DiagnosticsViewer } from '../diagnostics/DiagnosticsViewer.jsx'
import {
  characterStageThemeVars,
  resolveCharacterThemeColor
} from '../../styles/character-theme.js'
import { LaboratoryOverlays } from '../labs/LaboratoryProvider.jsx'
import { CharacterGroups, ChatItem } from './HomeNavigation.jsx'
import { resolveActiveChatPhases } from './active-chat-phases.js'
import { Subtitle } from './StageSubtitle.jsx'
import { Composer, ModelControl } from './Composer.jsx'
import { useHomeLayout, useStageTransition } from './use-home-layout.js'
import logo from '../../assets/welcome/logo.svg'
import wordmark from '../../assets/welcome/wordmark.svg'
import { useSceneLight } from './use-scene-light.js'
import { useHistoryMotion } from './use-history-motion.js'
import './home.css'

/* global __ENABLE_FAKE_DIAGNOSTICS__ */

const storyControls =
  'button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="menu"], [role="dialog"], [popover], .home-composer, .interaction-card, .story-rail'

/** @typedef {{kind: 'characters', initialId?: string, focusVoice?:boolean, focusAffiliation?: boolean, initialTab?: 'roles'|'personas', initialPersonaId?: string} | {kind: 'settings', entry: {section: string, target?: string}} | {kind:'android-download'} | {kind:'chat-download',chat:object} | {kind: 'outfits', target: {characterId: string, formId: string, tab?: string, section?: string, backgroundTab?: string}} | {kind: 'theatre', chat: import('../../../../shared/contracts/conversation.js').Chat|null} | {kind: 'downloads', category: 'all'|'resources'|'outfits'|'backgrounds'} | {kind: 'outfit-detail'|'voice-editor', render: (onClose: () => void) => import('react').ReactNode}} HomeDialogContent */
/** @typedef {HomeDialogContent & import('../../components/ui/use-dialog-navigation.js').DialogPage} HomeDialogPage */

function downloadPage(category) {
  return { kind: 'downloads', title: '下载中心', layout: 'download-center', category }
}

function findReplayTurnId(snapshot) {
  if (!snapshot || snapshot.activeTurnId) return null
  const turns = snapshot.chat.turns ?? []
  const ordered = snapshot.chat.mode === 'scripted-dialogue' ? turns : [...turns].reverse()
  for (const turn of ordered) {
    for (const message of turn.messages ?? []) {
      if (message.kind !== 'assistant') continue
      for (const part of message.parts ?? []) {
        if (part.kind === 'dialogue' && part.lines.some(isReplayableDialogue)) return turn.id
      }
    }
  }
  return null
}

const noSubscription = () => () => {}

// 运行中断网时，仍保留电脑刚发来的目录和舞台上已经打开的对话。只能用本机正文判断其他条目是否可读。
function useSidebarChats(chats, history, openChatId) {
  const copies = useSyncExternalStore(
    history?.subscribe ?? noSubscription,
    () => history?.current().chats
  )
  return useMemo(() => {
    if (!copies) return chats
    const available = new Set(
      copies.filter((chat) => Array.isArray(chat.rows)).map((chat) => chat.id)
    )
    return chats.map((chat) => ({
      ...chat,
      offlineMissing: chat.id !== openChatId && !available.has(chat.id)
    }))
  }, [copies, chats, openChatId])
}

/** @param {{client: import('../../backend/client.js').BackendClient, setup: object, setupState: object, startupPending: boolean, onStartupReady: () => void}} props 应用连接、后台任务和启动封面。 @returns {import('react').ReactElement} 正式主页，历史悬浮于稳定舞台之上。 */
export function HomePage({ client, setup, setupState, startupPending, onStartupReady }) {
  const [flow] = useState(() => new HomeFlow(client))
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot)
  useEffect(() => platformHost().offline?.observe(flow), [flow])
  const ComputerMenu = platformHost().computer?.Menu
  const offline = !!platformHost().offline && !setupState.connected
  const OfflineStatus = platformHost().offline?.Status
  const [hint, saveHint] = useState(null)
  function setNetworkHint(message) {
    saveHint({ target: state.target, draft: state.draft, message })
  }
  const networkHint =
    hint?.target === state.target && hint.draft === state.draft ? hint.message : ''
  const PendingText = platformHost().offline?.PendingText
  const applicationUpdate = useApplicationUpdate()
  const [toolbarExpanded, setToolbarExpanded] = useState(false)
  const mobile = useMobileLayout()
  const [drawer, setDrawer] = useState(false)
  const [clean, setClean] = useState(false)
  const [mobileTools, setMobileTools] = useState(false)
  const shortcuts = useStageShortcuts(setMobileTools)
  const pickerDismiss = useRef(null)
  const storyDisplay = useRef(null)
  useEffect(() => () => storyDisplay.current?.restore(), [])
  const [sidebarHidden, setSidebarHidden] = useState(false)
  const collapse = useRef(null)
  const restore = useRef(null)
  function toggleSidebar() {
    const hidden = mobile ? !drawer : sidebarHidden
    const next = hidden ? collapse : restore
    if (mobile) {
      setMobileTools(false)
      setDrawer(!drawer)
    } else setSidebarHidden(!sidebarHidden)
    requestAnimationFrame(() => next.current?.focus({ preventScroll: true }))
  }
  const [auto, setAuto] = useState(
    () => !mobile || platformHost().preferences.device.getItem('mobile.storyAuto') !== 'false'
  )
  const {
    story,
    railOpen,
    setRailOpen,
    toolsOpen,
    setToolsOpen,
    writing,
    setWriting,
    navigation,
    rememberScroll,
    historyTab,
    setHistoryTab,
    historyOpen: regularHistory,
    setHistoryOpen,
    expandedRoleId,
    setExpandedRoleId,
    stageElement,
    changeStageLayout,
    reading,
    previousStageCenterRef
  } = useHomeLayout(state.target.tab)
  const pendingStoryReply = useRef(null)
  /** @type {ReturnType<typeof useDialogNavigation<HomeDialogPage>>} */
  const { frames, open, push, dismiss } = useDialogNavigation()
  const [diagState, setDiagState] = useState(null)
  const [savingFakeScenario, setSavingFakeScenario] = useState(false)
  const [loadedChatDiag, setChatDiag] = useState(null)
  const [scenarioPlan, setScenarioPlan] = useState(null)
  const [fillingScenario, setFillingScenario] = useState(false)

  useEffect(() => {
    let cancelled = false
    client.diagnostics
      .getState()
      .then((info) => {
        if (cancelled) return
        setDiagState(info)
        if (!info.enabled) setChatDiag(null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [
    client,
    state.settings?.diagnostics?.enabled,
    state.settings?.diagnostics?.showUsageSummary,
    frames.length
  ])

  const activeChatId = state.target.chatId
  const activeTurnCount = state.snapshot?.chat?.turns?.length ?? 0
  const activeTurnId = state.snapshot?.activeTurnId ?? null
  const chatDiag =
    diagState?.enabled && loadedChatDiag?.chatId === activeChatId
      ? loadedChatDiag
      : { captureEnabled: false, runs: [] }

  useEffect(() => {
    if (!diagState?.enabled || !activeChatId) return
    let cancelled = false
    client.diagnostics
      .listChatRuns(activeChatId)
      .then((result) => {
        if (!cancelled) {
          setChatDiag({
            chatId: activeChatId,
            captureEnabled: Boolean(result.captureEnabled),
            runs: result.runs ?? []
          })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [client, diagState?.enabled, activeChatId, activeTurnCount, activeTurnId])

  function openDiagnosticsViewer(turnId = null, exportMode = false) {
    if (!activeChatId) return
    open({
      kind: 'diagnostics',
      title: '开发者诊断与请求快照',
      layout: 'diagnostics-dialog',
      chatId: activeChatId,
      turnId,
      exportMode
    })
  }

  function fillRealScenario(scenario) {
    flow.setDraft(scenario.steps[0].prompt)
    setScenarioPlan({
      key: inputKey(flow.getSnapshot().target),
      scenario,
      stepIndex: 0,
      sent: false
    })
  }

  async function fillNextScenarioStep() {
    const { target, draft } = flow.getSnapshot()
    const next = scenarioPlan.stepIndex + 1
    setFillingScenario(true)
    try {
      await client.diagnostics.prepareScenario(target.chatId, scenarioPlan.scenario.id, next)
      const current = flow.getSnapshot()
      if (current.target !== target || current.draft !== draft) return
      flow.setDraft(scenarioPlan.scenario.steps[next].prompt)
      setScenarioPlan({ ...scenarioPlan, stepIndex: next, sent: false })
    } catch (error) {
      if (flow.getSnapshot().target === target) flow.update({ problem: error.message })
    } finally {
      setFillingScenario(false)
    }
  }

  async function openRealScenario(scenario) {
    const created = await client.diagnostics.createScenarioChat({
      scenarioId: scenario.id,
      characterId: state.target.characterId,
      model: selectedModel(state),
      formId: activeForm
    })
    await flow.refreshChats()
    flow.select({
      characterId: created.characterId,
      chatId: created.chatId,
      tab: 'single-character'
    })
    fillRealScenario(scenario)
  }

  async function fillFakeScenario(scenario) {
    const { target, draft } = flow.getSnapshot()
    await client.diagnostics.setPendingFakeScenario(target.chatId, scenario.id)
    const current = flow.getSnapshot()
    if (current.target === target && current.draft === draft)
      flow.setDraft('请运行「' + scenario.title + '」诊断。')
  }

  async function chooseFakeScenario(scenarioId) {
    const { target, snapshot } = flow.getSnapshot()
    if (scenarioId === snapshot?.diagnosticScenarioId || !target.chatId) return
    setSavingFakeScenario(true)
    try {
      await client.diagnostics.setFakeScenario(target.chatId, scenarioId)
    } catch (error) {
      if (flow.getSnapshot().target === target) flow.update({ problem: error.message })
    } finally {
      setSavingFakeScenario(false)
    }
  }

  async function handleToggleChatCapture(nextEnabled) {
    if (!activeChatId) return
    try {
      const updated = await client.diagnostics.setChatCapture(activeChatId, nextEnabled)
      if (flow.getSnapshot().target.chatId !== activeChatId) return
      setChatDiag((prev) => ({
        chatId: activeChatId,
        captureEnabled: updated.captureEnabled,
        runs: prev?.chatId === activeChatId ? prev.runs : []
      }))
    } catch (error) {
      if (flow.getSnapshot().target.chatId === activeChatId) throw error
    }
  }
  const messageInput = useCallback(
    () => stageElement.current?.querySelector('.home-composer textarea'),
    [stageElement]
  )
  const stagePress = useRef(null)
  const [toolAnchor, setToolAnchor] = useState(() => {
    try {
      const point = JSON.parse(platformHost().preferences.device.getItem('toolbarAnchor'))
      if (
        Number.isFinite(point?.x) &&
        Number.isFinite(point?.y) &&
        ['vertical', 'horizontal'].includes(point.orientation)
      )
        return point
    } catch {
      /* 位置失效时使用舞台右上角的默认位置。 */
    }
    return null
  })
  function rememberToolAnchor(point) {
    setToolAnchor(point)
    try {
      platformHost().preferences.device.setItem('toolbarAnchor', JSON.stringify(point))
    } catch {
      /* 禁用本地存储时仍可拖动。 */
    }
  }
  const reminderRecords = state.snapshot?.chat.meta.reminders
  const reminders = useMemo(() => pendingReminders(reminderRecords), [reminderRecords])
  const [turnReplay, setTurnReplay] = useState(null)
  const [branchLink, setBranchLink] = useState(null)
  const [deleteTarget, setDeleting] = useState(null)
  const deleting =
    deleteTarget && state.chats.some((chat) => chat.id === deleteTarget.id) ? deleteTarget : null
  // 在另一端删除剧本后，打开的设置页也随目标失效，不能把旧表单套给相邻剧本。
  useEffect(() => {
    const frame = frames.at(-1)
    if (
      frame?.page.kind === 'theatre' &&
      frame.page.chat &&
      frame.page.chat.id !== state.target.chatId
    )
      dismiss(frame.id)
  }, [frames, state.target.chatId, dismiss])
  const rootDialog = frames[0]?.page.kind
  const activeDialog = frames.at(-1)?.page.kind
  const [voiceInstall, setVoiceInstall] = useState(null)
  const [backgroundTarget, setBackgroundTarget] = useState(null)
  const [wardrobeTarget, setWardrobeTarget] = useState(null)
  const commandPickerTarget = useRef(null)
  const restorePickerFocus = useCallback(
    (keyboardApply = false) => {
      if (flow.getSnapshot().target !== state.target) return false
      if (!keyboardApply && commandPickerTarget.current !== state.target) return false
      const input = messageInput()
      if (!input || input.disabled) return false
      input.focus({ preventScroll: true })
      return document.activeElement === input
    },
    [flow, messageInput, state.target]
  )
  const [pickerPreview, setPickerPreview] = useState(null)
  const [readyPreview, setReadyPreview] = useState(undefined)
  const { undoLook, undoOutfit, undoBackground, restoreLook } = useLookUndo(flow, state, offline)
  const [galleryPreview, setGalleryPreview] = useState(null)
  const closeBackground = useCallback(() => {
    setBackgroundTarget(null)
    setPickerPreview(null)
    setReadyPreview(undefined)
  }, [])
  const closeWardrobe = useCallback(() => setWardrobeTarget(null), [])
  const [localLook, setLocalLook] = useState(null)
  const [lookPanel, setLookPanel] = useState(null)
  const [storySlot, setStorySlot] = useState(null)
  const preview = localLook?.target === state.target ? localLook : null
  const LocalLooks = platformHost().offline?.Looks
  let currentBackground = state.draftBackground
  if (state.target.chatId)
    currentBackground = state.snapshot
      ? state.snapshot.chat.meta.settings.presentation.background
      : state.restoredStage?.background
  if (preview && 'background' in preview) currentBackground = preview.background
  const backgroundKnown = state.target.chatId
    ? Boolean(state.snapshot || state.restoredStage)
    : !state.loading
  const [decodedBackground, setDecodedBackground] = useState(undefined)
  const backgroundId = currentBackground?.id ?? null
  const stageCovered = Boolean(deleting || voiceInstall || (story && regularHistory))
  const backgroundSuspended = Boolean(rootDialog || stageCovered)
  let stagePreview = null
  if (!stageCovered && activeDialog === 'outfits') stagePreview = galleryPreview
  else if (!backgroundSuspended && backgroundTarget === state.target) stagePreview = pickerPreview
  const [wardrobeActor, setWardrobeActor] = useState(null)
  const [stageEditor, setStageEditor] = useState(null)
  const [replaceTarget, setReplaceTarget] = useState(null)
  const isTheatre = state.target.tab === 'scripted-dialogue'
  const theatreChat = isTheatre && !state.snapshot?.participantIssue ? state.snapshot?.chat : null
  const editor = !mobile && theatreChat && stageEditor?.target === state.target ? stageEditor : null
  const theatreRoles = (theatreChat?.characterIds ?? [])
    .map((id) => state.characters.find((item) => item.id === id))
    .filter(Boolean)
  const now = useRevealClock(state.snapshot?.chat.meta.lotteries)
  const activeInteraction = useActiveInteraction(state, now)
  const revealPending =
    state.snapshot?.chat.meta.lotteries?.some((item) => item.revealAt > now) ?? false
  const { stage, canvas, stageState, subtitles, onRecordingChange, sound } = useHomeStage({
    client,
    flow,
    state,
    isTheatre,
    revealPending,
    story,
    mobile,
    auto
  })
  useEffect(() => {
    if (!LocalLooks || !stage.current) return
    stage.current.preview = preview?.models
    stage.current.progress(stage.current.player.getSnapshot())
  }, [LocalLooks, preview, stage])
  const mobileNormal = mobile && !story
  useLayoutEffect(() => {
    if (!mobile || !drawer) return
    const controller = stage.current
    controller?.setObscured(true, 'drawer')
    return () => controller?.setObscured(false, 'drawer')
  }, [mobile, drawer, stage])
  const mobilePage = mobile && !!rootDialog
  useLayoutEffect(() => {
    if (!mobilePage) return
    const home = stageElement.current?.closest('.home-page')
    if (!home) return
    // 页面独占输入法的高度变化。固定下层视口，返回时一次恢复实际尺寸。
    const bounds = home.getBoundingClientRect()
    home.style.height = bounds.height + 'px'
    home.style.top = bounds.top + 'px'
    return () => {
      home.style.removeProperty('height')
      home.style.removeProperty('top')
    }
  }, [mobilePage, stageElement])
  useEffect(() => {
    if (!mobilePage) return
    const controller = stage.current
    controller?.setObscured(true, 'page')
    return () => controller?.setObscured(false, 'page')
  }, [mobilePage, stage])
  const OfflineStorage = platformHost().offline?.Storage
  function showChatDownload(chat) {
    open({ kind: 'chat-download', title: '会话离线保存', layout: 'offline-chat-page', chat })
  }
  const downloadChat = mobile && OfflineStorage ? showChatDownload : undefined
  const pickerOpen =
    backgroundTarget === state.target || wardrobeTarget === state.target || !!editor?.panel
  useEffect(() => {
    if (startupPending || pickerOpen || deleting || voiceInstall || frames.length > 1) return
    return platformHost().windowControls?.onPrepareRelease(() => {
      if (document.querySelector('[data-keep-window], [data-dialog-busy]')) return false
      if (
        document.querySelector('dialog[open]') &&
        !document.querySelector(
          '.settings-content:is([data-section="application"], [data-section="devices"])'
        )
      )
        return false
      return flow.canReleaseWindow()
    })
  }, [flow, startupPending, pickerOpen, deleting, voiceInstall, frames.length])
  useEffect(() => {
    if (startupPending || deleting || voiceInstall) return
    return platformHost().windowControls?.onOpenDevices(() => {
      const devices = document.querySelector('.settings-content[data-section="devices"]')
      if (devices && !devices.closest('[hidden], [inert]')) return
      push({
        kind: 'settings',
        title: '设置',
        layout: 'settings-dialog',
        entry: { section: 'devices' }
      })
    })
  }, [startupPending, deleting, voiceInstall, push])
  const sheet = useMobileSheet({
    active: mobileNormal,
    stageElement,
    stage,
    reading,
    tab: historyTab,
    line: stageState.lineKey,
    chatId: state.target.chatId,
    toolsOpen: mobileTools,
    suspended: pickerOpen || clean
  })
  useMobileCamera(stage, mobile, stageState.speakerId, stageState.actors?.length === 2, story)
  const historyOpen = mobileNormal ? sheet.snap > 0 && !pickerOpen && !clean : regularHistory
  const lighting = useSceneLight(stage)
  const theatreStage = isTheatre
    ? resolveTheatreStageState({
        actors: theatreRoles,
        sides: stageState.sides,
        orientation: theatreChat?.meta.settings.presentation.orientation,
        requestedPanel: editor?.panel ?? null
      })
    : null
  const subtitleChat = state.snapshot?.chat.id === stageState.chatId ? state.snapshot?.chat : null
  const currentReplay = turnReplay?.chatId === state.target.chatId ? turnReplay : null
  const downloadsOpen = activeDialog === 'downloads'
  const downloads = useDownloadJobs(client, {
    outfits: downloadsOpen || frames.some(({ page }) => page.kind === 'outfits'),
    backgrounds: downloadsOpen || frames.some(({ page }) => page.kind === 'outfits'),
    resources:
      downloadsOpen ||
      frames.some(({ page }) => ['settings', 'characters', 'voice-editor'].includes(page.kind))
  })
  const completedResource = downloads.resources
    .filter((job) => job.status === 'succeeded')
    .sort((a, b) => b.completedAt - a.completedAt)[0]?.id
  useEffect(() => {
    if (!completedResource) return
    void setup.refreshFeatures()
    void setup.refreshManagedCatalog({ localChanged: true })
  }, [completedResource, setup])
  useEffect(() => {
    void flow.mount()
    return () => flow.dispose()
  }, [flow])
  useEffect(() => {
    void setup.refreshFeatures()
  }, [setup])
  // 启动封面移除后立即接收快捷键，避免首帧已可交互但被动副作用还没有注册监听。
  useLayoutEffect(() => {
    if (startupPending || deleting || voiceInstall || rootDialog || (story && historyOpen)) return
    const isMac = platformHost().shortcutModifier === 'meta'
    function handleSettingsShortcut(event) {
      const hasModifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (
        !hasModifier ||
        event.key !== ',' ||
        event.altKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        event.isComposing
      )
        return
      event.preventDefault()
      if (!event.repeat)
        open({
          kind: 'settings',
          title: '设置',
          layout: 'settings-dialog',
          entry: { section: 'connections' }
        })
    }
    window.addEventListener('keydown', handleSettingsShortcut)
    return () => window.removeEventListener('keydown', handleSettingsShortcut)
  }, [startupPending, deleting, voiceInstall, rootDialog, open, story, historyOpen])
  useEffect(() => {
    if (
      startupPending &&
      !state.loading &&
      stageState.modelsSettled &&
      backgroundKnown &&
      decodedBackground === backgroundId
    ) {
      onStartupReady()
    }
  }, [
    startupPending,
    state.loading,
    stageState.modelsSettled,
    backgroundKnown,
    decodedBackground,
    backgroundId,
    onStartupReady
  ])
  function retryStageModel() {
    stage.current?.retryModel(
      isTheatre ? theatreRoles.findIndex((item) => item.id === role?.id) : undefined
    )
  }
  function chooseStageOutfit(formId, model, characterId = role?.id, checkForm = true) {
    stage.current?.stopReplay()
    return flow.chooseOutfit(formId, model, characterId, checkForm)
  }
  async function chooseStageForm(formId) {
    stage.current?.stopReplay()
    const current = flow.getSnapshot()
    if (current.sending) return
    const { target } = current
    if (target.chatId) {
      await client.conversations.patchSettings(target.chatId, {
        characters: { [target.characterId]: { formId } }
      })
      return
    }
    await flow.chooseForm(formId)
  }
  function zoomModel(factor) {
    const index = editor?.selected ?? 0
    stage.current?.zoom(factor, index)
    if (isTheatre) saveFrame(index)
  }
  function resetModel() {
    if (mobile) return stage.current?.resetMobileCamera?.()
    const index = editor?.selected ?? 0
    stage.current?.resetLayout(index)
    if (isTheatre) saveFrame(index)
  }
  function report(error) {
    if (flow.getSnapshot().target === state.target) flow.update({ problem: error.message })
  }
  function saveFrame(index) {
    void stage.current?.saveFrame(index).catch(report)
  }
  function setPanel(panel) {
    if (panel && !mobileNormal) setHistoryOpen(false)
    // 当前服装不支持面对面时不允许停留在「朝向」页签，统一落回站位面板。
    const nextPanel = panel === 'orientation' && !theatreStage?.canFace ? 'position' : panel
    setStageEditor(
      nextPanel
        ? { target: state.target, panel: nextPanel, selected: editor?.selected ?? null }
        : null
    )
  }
  function chooseSide(selected) {
    setStageEditor({ target: state.target, panel: 'position', selected })
  }
  function face(orientation) {
    void client.conversations
      .patchSettings(state.target.chatId, { presentation: { orientation } })
      .catch(report)
  }
  function setupTheatre(chat) {
    setReplaceTarget(null)
    open({
      kind: 'theatre',
      title: chat ? '剧场设定' : '新建小剧场',
      layout: 'theatre-settings-dialog',
      chat
    })
  }
  function generateTheatre() {
    if (
      replaceTarget?.target === state.target &&
      JSON.stringify(replaceTarget.turns) !== JSON.stringify(state.snapshot.history.turns)
    ) {
      setReplaceTarget(null)
      flow.update({ problem: '剧本已更新，请查看后重新确认。' })
      return
    }
    if (theatreChat.turns.length && replaceTarget?.target !== state.target) {
      setReplaceTarget({ target: state.target, turns: state.snapshot.history.turns })
      return
    }
    setReplaceTarget(null)
    stage.current?.stopReplay()
    if (stage.current) stage.current.player.suppressScript = false
    void flow.generateTheatre(replaceTarget?.target === state.target ? replaceTarget.turns : [])
  }
  function showReminders() {
    openHistoryPanel('reminders')
  }
  function showHistory() {
    openHistoryPanel('history')
  }
  function openHistoryPanel(tab) {
    setHistoryTab(tab)
    if (story) {
      if (mobile) setRailOpen(false)
      setToolsOpen(false)
      closeWardrobe()
      stage.current?.setReadingLog(true)
    }
    setStageEditor(null)
    closeBackground()
    if (mobileNormal) sheet.choose(sheet.snap || 1)
    else setHistoryOpen(true)
  }
  function hideHistory() {
    if (story) stage.current?.setReadingLog(false)
    if (mobileNormal) sheet.choose(0)
    else setHistoryOpen(false)
  }
  function playHistoryAudio(audio, signal, onStop) {
    const controller = stage.current
    if (!controller) return onStop()
    if (!story) controller.stopReplay()
    controller.playHistoryAudio(audio, signal, onStop)
  }
  function toggleStageReplay() {
    void stage.current?.replayLine(state.target.chatId)
  }
  function playHistoryTurn(turnId) {
    if (currentReplay?.id === turnId && !currentReplay.error) {
      stage.current?.stopReplay()
      return
    }
    startHistoryTurn(turnId)
  }
  function replayFromStoryLog(turnId) {
    // 先替换记录页下方暂停的回放，避免关页时旧台词短暂续播。
    startHistoryTurn(turnId)
    hideHistory()
    requestAnimationFrame(() => stageElement.current?.focus())
  }
  function startHistoryTurn(turnId) {
    const chatId = state.target.chatId
    const controller = stage.current
    if (!chatId || !controller) return
    const request = { chatId, id: turnId, error: null }
    setTurnReplay(request)
    void controller.replayTurn(chatId, turnId, (error) => {
      setTurnReplay((current) => {
        if (current !== request) return current
        return error ? { ...request, error: error.message || '本轮回复无法回放。' } : null
      })
    })
  }
  function sendMessage(onAccepted) {
    if (offline || platformHost().computer?.offline) {
      try {
        if (flow.queueText()) return
      } catch (error) {
        setNetworkHint(error.message)
        return
      }
      const stored = platformHost().drafts.getItem(
        'dsakiko.home.draft.v1.' + inputKey(state.target)
      )
      setNetworkHint(
        stored === flow.input().text ? '已保存草稿，连接后请手动发送' : '本机空间不足，草稿尚未保存'
      )
      return
    }
    return flow.send((chatId) => {
      setScenarioPlan((plan) => {
        if (!plan || plan !== currentPlan) return plan
        return { ...plan, key: 'chat:' + chatId, sent: true }
      })
      stage.current?.stopReplay(chatId)
      onAccepted?.()
      if (!flow.input().text) setWriting(false)
    }, diagnosticOptions !== null)
  }
  function switchCommandChat(chat) {
    setExpandedRoleId(chat.characterIds[0])
    flow.selectChat(chat)
  }
  async function clearCommandChat(chatId, expected) {
    try {
      await client.conversations.rollback(chatId, null, expected)
    } catch (error) {
      flow.acceptConflict(error)
      throw error
    }
    stage.current?.stopReplay(chatId)
  }
  function enterStory() {
    if (mobile) {
      if (!platformHost().enterStoryDisplay) storyDisplay.current = requestStoryDisplay()
      setMobileTools(false)
      messageInput()?.blur()
    }
    setWriting(
      !mobile &&
        Boolean(
          state.draft ||
          flow.input().attachments.items.length ||
          document.activeElement === messageInput() ||
          document.querySelector('.home-voice-input [aria-label="取消语音输入"]')
        )
    )
    setHistoryOpen(false)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
    changeStageLayout(true)
    if (document.activeElement !== messageInput()) stageElement.current?.focus()
  }

  function exitStory() {
    // 小米退出全屏后先恢复竖屏，再恢复地址栏。残留的编辑焦点会把地址栏误判为输入法。
    if (mobile && document.documentElement.hasAttribute('data-miui')) messageInput()?.blur()
    storyDisplay.current?.restore()
    storyDisplay.current = null
    setClean(false)
    if (mobile || !auto) stage.current?.stopReplay()
    stage.current?.player.setReplayAuto(true)
    stage.current?.setReadingLog(false)
    for (const popup of document.querySelectorAll(':popover-open')) popup.hidePopover()
    changeStageLayout(false)
    setRailOpen(false)
    setToolsOpen(false)
    setHistoryOpen(false)
    setWriting(false)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
    setVoiceInstall(false)
    setReplaceTarget(null)
    for (const frame of [...frames].reverse()) dismiss(frame.id)
    requestAnimationFrame(() => {
      if (document.activeElement !== messageInput())
        stageElement.current?.querySelector('.desktop-story')?.focus()
    })
  }

  // 系统返回可能直接退出全屏，绕过 CloseWatcher。预先全屏和拒绝请求时仍保留剧情。
  const handleFullscreenChange = useEffectEvent(() => {
    if (storyDisplay.current?.acquired && !document.fullscreenElement) exitStory()
  })
  useEffect(() => {
    if (!mobile || !story) return
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [mobile, story])

  function toggleRail() {
    setRailOpen(!railOpen)
    setToolsOpen(false)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
  }

  function hideStoryInterface() {
    toggleRail()
    setClean(true)
  }

  function toggleEditor() {
    if (mobile && !editorVisible) {
      // 手机浏览器只允许在本次触摸事件内唤起键盘。
      flushSync(() => {
        setRailOpen(false)
        setToolsOpen(false)
        setWriting(true)
      })
      messageInput()?.focus({ preventScroll: true })
      return
    }
    setWriting(!editorVisible)
    if (!editorVisible) requestAnimationFrame(() => messageInput()?.focus())
    else if (mobile) messageInput()?.blur()
  }

  function openStageTools() {
    setToolsOpen(!toolsOpen)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
  }

  function toggleStoryReplay() {
    if (replaying) return stage.current?.stopReplay()
    setToolsOpen(false)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
    if (replayTurnId) playHistoryTurn(replayTurnId)
  }

  function toggleStoryAuto(event) {
    setAuto(!auto)
    if (mobile) platformHost().preferences.device.setItem('mobile.storyAuto', String(!auto))
    // 鼠标切换后让空格继续用于翻句；键盘操作工具栏时保留按钮焦点。
    if (event.detail) stageElement.current?.focus()
  }

  function advanceStory() {
    // 长台词先在同一句内翻页，留一行衔接。原文、译文和播放时钟始终使用同一条记录。
    const body = mobile && stageElement.current?.querySelector('.mobile-story-body')
    if (
      body &&
      (stageState.waiting || stage.current?.player.captionComplete()) &&
      body.scrollTop + body.clientHeight < body.scrollHeight - 1
    ) {
      body.scrollTop += Math.max(1, body.clientHeight - 22)
      return
    }
    stage.current?.player.advanceReplay(mobile)
  }

  function startStagePress(event) {
    stagePress.current = null
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      event.target.closest(storyControls) ||
      document.querySelector(':popover-open')
    )
      return
    if (
      mobile &&
      event.target.closest('.history-panel,.stage-wardrobe,.stage-toolbar,.mobile-grip')
    )
      return
    if (mobile && stage.current) stage.current.lastModelPress = null
    stagePress.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      started: event.timeStamp,
      dismiss:
        mobile &&
        (pickerOpen ||
          document.activeElement === messageInput() ||
          !!stageElement.current.querySelector('[data-mobile-tools]'))
    }
  }

  function trackStagePress(event) {
    const press = stagePress.current
    // 画布会捕获指针，拖动结束时也会收到 click；即使拖回原点也不能翻句。
    if (
      press?.id === event.pointerId &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
    )
      stagePress.current = null
  }

  // Android WebView 在画布捕获触摸后可能只派发 pointerup，不再合成 click。
  // 手机剧情只监听一次松手，工具仍由各自的 click 处理。
  function clickStoryStage(event) {
    const press = stagePress.current
    stagePress.current = null
    if (
      press &&
      (event.type !== 'pointerup' || event.pointerId === press.id) &&
      event.button === 0 &&
      !event.defaultPrevented &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4 &&
      !event.target.closest(storyControls) &&
      !window.getSelection()?.toString()
    ) {
      if (!mobile) return advanceStory()
      if (story && event.timeStamp - press.started > 550) return
      if (press.dismiss) {
        messageInput()?.blur()
        return
      }
      if (clean) return setClean(false)
      if (story) {
        if (writing) return setWriting(false)
        if (railOpen) toggleRail()
        if (!historyOpen && !rootDialog && !deleting && !voiceInstall) advanceStory()
        return
      }
      if (stage.current?.lastModelPress === press.id || event.target.closest('.home-subtitle'))
        return
      setMobileTools(false)
    }
  }
  function mobileReturn(target) {
    // Android 通常由输入法消费第一次返回。若浏览器同时通知网页，先结束输入，保持当前档位。
    if (document.documentElement.hasAttribute('data-keyboard')) {
      const input = document.activeElement
      if (input?.matches('textarea, input, [contenteditable="true"]')) input.blur()
      return
    }
    if (drawer) return toggleSidebar()
    if (clean) return setClean(false)
    if (pickerOpen) {
      if (pickerDismiss.current) {
        pickerDismiss.current()
        return
      }
      closeWardrobe()
      closeBackground()
      setStageEditor(null)
      return
    }
    if (story) {
      if (toolsOpen) return openStageTools()
      if (railOpen) return toggleRail()
      if (writing) return setWriting(false)
      return exitStory()
    }
    if (mobileTools) return setMobileTools(false)
    sheet.choose(target ?? (sheet.snap === 2 ? 1 : 0))
    return true
  }
  useMobileBack(
    mobile &&
      !rootDialog &&
      !stageCovered &&
      (story || clean || drawer || pickerOpen || mobileTools || historyOpen),
    mobileReturn,
    mobileNormal ? sheet : null
  )
  const [missingHint, setMissingHint] = useState(null)
  useEffect(() => {
    if (!missingHint) return
    const timeout = setTimeout(() => setMissingHint(null), 2400)
    return () => clearTimeout(timeout)
  }, [missingHint])
  function onNavigationClick(event) {
    if (event.target.closest('[data-offline-missing]')) {
      setMissingHint(Date.now())
      return
    }
    setMissingHint(null)
    if (event.target.closest('.home-new-chat,.home-chat-row > button:first-child')) setDrawer(false)
  }

  function cancelDelete() {
    setDeleting(null)
  }
  function openSettings(section = 'connections', target) {
    open({ kind: 'settings', title: '设置', layout: 'settings-dialog', entry: { section, target } })
  }
  function openReplyLanguage() {
    openSettings('application', 'reply-language')
  }
  function openAsrInstall() {
    setVoiceInstall('asr')
  }
  function cancelVoiceInstall() {
    setVoiceInstall(null)
  }
  function goToVoiceDownload() {
    cancelVoiceInstall()
    openSettings('resources', voiceInstall)
  }
  function showAndroidDownload() {
    push({ kind: 'android-download', title: '下载手机客户端', layout: 'android-download-dialog' })
  }
  function showVoiceDetail(title, render) {
    push({ kind: 'voice-editor', title, layout: 'voice-editor-dialog', render })
  }
  function showOutfits(target) {
    open({ kind: 'outfits', title: '舞台资源', layout: 'outfit-manager', target })
  }
  function openBackgroundPicker(fromCommand = false) {
    closeWardrobe()
    commandPickerTarget.current = fromCommand ? state.target : null
    if (story && !mobile) setToolsOpen(true)
    const selectedActor = theatreRoles[editor?.selected]
    if (selectedActor) setWardrobeActor({ target: state.target, id: selectedActor.id })
    setBackgroundTarget(state.target)
  }
  function toggleBackgroundPicker() {
    if (backgroundTarget === state.target) closeBackground()
    else openBackgroundPicker()
  }
  function openWardrobePicker(fromCommand = false) {
    closeBackground()
    commandPickerTarget.current = fromCommand ? state.target : null
    if (story && !mobile) setToolsOpen(true)
    setWardrobeTarget(state.target)
  }
  function showBackgrounds(backgroundTab = 'online') {
    const actor = theatreRoles[editor?.selected] ?? role ?? state.characters[0]
    const formId =
      state.snapshot?.chat.meta.settings.characters[actor?.id]?.formId ??
      (isTheatre ? null : state.draftOutfit?.formId) ??
      actor?.defaultFormId
    showOutfits({ characterId: actor?.id, formId, section: 'backgrounds', backgroundTab })
  }
  async function applyManagedBackground(asset) {
    await flow.chooseBackground(asset)
    closeBackground()
    for (const frame of [...frames].reverse()) dismiss(frame.id)
  }
  function openOutfits(formId) {
    showOutfits({ characterId: role.id, formId })
  }
  function showOutfitDetail(title, render) {
    push({ kind: 'outfit-detail', title, layout: 'outfit-detail-dialog', render })
  }
  function refreshStageOutfit() {
    const current = flow.getSnapshot()
    if (!current.target.chatId && !current.draftOutfit)
      void stage.current?.select(current.target.characterId, null, null)
  }
  function dismissDialog(id) {
    if (
      frames.length === 1 &&
      frames[0].id === id &&
      ['outfits', 'characters'].includes(rootDialog)
    )
      refreshStageOutfit()
    dismiss(id)
  }
  function showDownloads() {
    open(downloadPage('all'))
  }
  function showStageDownloads(section) {
    push(downloadPage(section))
  }
  function showResourceDownloads() {
    push(downloadPage('resources'))
  }
  function showStorageDownloads() {
    push(downloadPage('all'))
  }
  function manageStoredCharacter(id, focusVoice = false) {
    push({
      focusVoice,
      kind: 'characters',
      title: '角色管理',
      layout: 'character-manager-dialog',
      initialId: id
    })
    void setup.refreshManagedCatalog()
  }
  function showDownloadMirrors() {
    push({
      kind: 'settings',
      title: '设置',
      layout: 'settings-dialog',
      entry: { section: 'application', target: 'mirrors' }
    })
  }
  function viewInstalledOutfit(target) {
    showOutfits({ ...target, tab: 'installed' })
  }
  function viewInstalledResource(target) {
    if (rootDialog === 'outfits') refreshStageOutfit()
    openSettings('resources', target)
  }
  async function tryManagedOutfit(characterId, formId, model, onClose) {
    if (characterId !== role?.id) return
    await chooseStageOutfit(formId, model, characterId, false)
    onClose()
  }
  function removeDraftOutfit(target, modelId) {
    flow.invalidateDraftOutfit(target.characterId, target.formId, modelId)
  }
  function refreshAffiliation() {
    void flow.refresh().catch(() => {})
  }
  function openCharacters(selected) {
    open({
      kind: 'characters',
      title: '角色管理',
      layout: 'character-manager-dialog',
      initialId: selected?.id ?? state.target.characterId,
      focusAffiliation: Boolean(selected && selected.bangDreamId === undefined)
    })
    void setup.refreshManagedCatalog()
  }
  function openAffiliation(role) {
    openCharacters(role)
  }
  function openIdentity() {
    if (!state.target.chatId) void flow.refreshPersonas()
    open({ kind: 'persona-picker', title: '我的身份', layout: 'persona-picker-dialog' })
  }
  function manageIdentities(initialPersonaId) {
    push({
      kind: 'characters',
      title: '角色管理',
      layout: 'character-manager-dialog',
      initialTab: 'personas',
      initialPersonaId,
      initialId: state.target.characterId
    })
    if (initialPersonaId) void flow.refreshPersonas()
    void setup.refreshManagedCatalog()
  }
  async function refreshCharacters(deletedId) {
    await flow.refresh()
    const current = flow.getSnapshot()
    if (deletedId && !current.target.chatId && current.target.characterId === deletedId)
      flow.newChat(current.characters[0]?.id ?? null)
    void setup.refreshManagedCatalog({ localChanged: true })
    void setup.refreshFeatures()
  }
  function editOutfits(characterId, formId, tab) {
    push({
      kind: 'outfits',
      title: '舞台资源',
      layout: 'outfit-manager',
      target: { characterId, formId, tab }
    })
  }
  async function confirmDelete(chat) {
    const done = await flow.deleteChat(chat)
    if (done) setDeleting(null)
    return done
  }
  const role = isTheatre
    ? (theatreRoles.find(
        (item) => wardrobeActor?.target === state.target && item.id === wardrobeActor.id
      ) ?? theatreRoles[0])
    : state.characters.find((item) => item.id === state.target.characterId)
  // 初次展开恢复的角色，之后折叠状态只由侧栏操作决定，切换页签不重置。
  const activeExpandedRoleId =
    expandedRoleId === undefined ? state.target.characterId : expandedRoleId
  const selection = role && state.snapshot?.chat.meta.settings.characters[role.id]
  const activeForm = selection?.formId ?? state.draftOutfit?.formId ?? role?.defaultFormId
  // 仅单人模式随当前角色形态应用主题色；小剧场模式保持应用默认主色，避免双人切换时视觉跳变。
  const activeThemeColor = isTheatre ? null : resolveCharacterThemeColor(role, activeForm)
  const renderPortrait = useCallback((...args) => stage.current?.renderPortrait(...args), [stage])
  const speaker = theatreRoles.find((item) => item.id === stageState.speakerId)
  const speakerColor = resolveCharacterThemeColor(
    speaker,
    theatreChat?.meta.settings.characters[speaker?.id]?.formId
  )
  const stageThemeStyle = characterStageThemeVars(activeThemeColor, true)
  const replayingTurn = Boolean(currentReplay && !currentReplay.error)
  const manualStage =
    story && replayingTurn && !auto && !historyOpen && !rootDialog && !voiceInstall && !deleting
  const replaying = replayingTurn || stageState.replayingLine
  const liveAuto = !mobile && !replaying && Boolean(state.sending || state.snapshot?.activeTurnId)
  const stageLocked = story && replaying
  const editorVisible = writing || (!mobile && !stageState.text && !state.snapshot?.activeTurnId)
  const storyWritable = Boolean(
    story && !isTheatre && state.target.characterId && !state.snapshot?.participantIssue
  )
  // 手机在姓名行提供回复，空会话也能输入。桌面空会话直接显示编辑器。
  const storyInputHandleVisible =
    storyWritable &&
    !activeInteraction.item &&
    (mobile || !editorVisible || Boolean(stageState.text || state.snapshot?.activeTurnId))
  const finishStoryReply = useEffectEvent((turnId) => {
    const finished = state.snapshot?.executions.some(
      (run) => run.turnId === turnId && run.state === 'finished'
    )
    if (mobile || !finished || replaying) return
    setWriting(true)
    // 展开后允许直接接话，同时保留用户在工具栏、记录或浮层中的键盘焦点。
    const frame = requestAnimationFrame(() => {
      const focus = document.activeElement
      if (
        document.hasFocus() &&
        (focus === document.body || focus === stageElement.current) &&
        !document.querySelector('dialog[open], :popover-open')
      )
        messageInput()?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  })
  useLayoutEffect(() => {
    const previous = pendingStoryReply.current
    pendingStoryReply.current =
      storyWritable && activeTurnId ? { chatId: activeChatId, turnId: activeTurnId } : null
    // 回放和恢复旧存档都不会激活新轮次。只在亲历的这一轮演出正常结束时展开一次。
    if (storyWritable && !activeTurnId && previous && previous.chatId === activeChatId)
      return finishStoryReply(previous.turnId)
  }, [storyWritable, activeChatId, activeTurnId])
  useStageTransition(story, canvas, stageElement, previousStageCenterRef)
  const desktopPanel = useHistoryMotion({
    stageElement,
    open: !mobile && historyOpen,
    story: story || mobile,
    tab: historyTab,
    reading,
    line: replaying ? null : stageState.lineKey,
    chatId: state.target.chatId
  })
  useEffect(() => {
    if (!story || mobile) return
    function shortcut(event) {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        // 原生浮层先处理 Escape，用户可以继续留在剧情舞台。
        if (document.querySelector('.story-reminders:popover-open')) return
        // 先关闭命令打开的换装或背景面板，再由下一次 Escape 退出剧情舞台。
        const commandPickerOpen =
          toolsOpen &&
          !backgroundSuspended &&
          commandPickerTarget.current === state.target &&
          (backgroundTarget === state.target || wardrobeTarget === state.target)
        if (commandPickerOpen || event.target.closest?.('[data-chat-command-escape]')) return
        event.preventDefault()
        event.stopImmediatePropagation()
        // 输入框展开且有台词可退回时，先按 Escape 收起输入框，再按一次才退出剧情舞台。
        if (storyInputHandleVisible && editorVisible && !historyOpen && !rootDialog) {
          setWriting(false)
          stageElement.current?.focus({ preventScroll: true })
          return
        }
        exitStory()
      } else if (
        event.code === 'Space' &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        manualStage &&
        !event.target.closest?.(storyControls)
      ) {
        event.preventDefault()
        advanceStory()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })
  const canChooseOutfit =
    role &&
    (!isTheatre || theatreRoles.length === 2) &&
    (!state.target.chatId || (state.snapshot?.chat && !state.snapshot.participantIssue)) &&
    (!historyOpen || mobileNormal) &&
    (!rootDialog || rootDialog === 'outfits') &&
    !voiceInstall &&
    !deleting
  const personaBusy = Boolean(
    isTheatre ||
    state.snapshot?.participantIssue ||
    !state.target.characterId ||
    stageState.replayingLine ||
    (currentReplay && !currentReplay.error) ||
    state.snapshot?.activeTurnId ||
    state.sending ||
    (state.target.chatId && state.snapshot?.activity !== 'idle')
  )
  const wardrobe = canChooseOutfit
    ? {
        role,
        client,
        open: wardrobeTarget === state.target,
        show: openWardrobePicker,
        close: closeWardrobe,
        chatSelection: selection,
        draftOutfit: state.draftOutfit,
        participants: isTheatre ? theatreRoles : null,
        ...(!isTheatre && {
          hasChat: Boolean(state.target.chatId),
          activeFormName: role.forms?.find((item) => item.id === activeForm)?.displayName ?? null,
          personaBusy,
          onChooseForm: chooseStageForm
        }),
        onActor: (id) => setWardrobeActor({ target: state.target, id }),
        stageState: isTheatre
          ? (stageState.actors?.[theatreRoles.indexOf(role)] ?? {})
          : stageState,
        savingDraft: !state.target.chatId && state.sending,
        previewActor: mobile
          ? stage.current?.actors[isTheatre ? theatreRoles.indexOf(role) : 0]
          : null,
        onChoose: chooseStageOutfit,
        onApplied: undoOutfit,
        onManage: openOutfits,
        onRetryModel: retryStageModel
      }
    : null
  const backgroundAvailable =
    (!historyOpen || mobileNormal) &&
    !state.loading &&
    !state.sending &&
    (!state.target.chatId || Boolean(state.snapshot))
  const voiceFeature = setupState.features?.characters?.find(
    ({ characterId, formId }) => characterId === role?.id && formId === activeForm
  )
  const gsvReady = setupState.features?.gsvReady
  const voiceEnabled =
    gsvReady === true && flow.replyVoiceEnabled(Boolean(voiceFeature?.autoEnabled))
  let voiceDisabledReason
  if (state.sending || flow.input().savingReplyVoice) voiceDisabledReason = '请稍候。'
  else if (state.target.chatId && !state.snapshot) voiceDisabledReason = '正在读取对话。'
  else if (state.snapshot?.persistence.state === 'failed')
    voiceDisabledReason = '重试保存后可切换。'
  async function toggleReplyVoice() {
    if (gsvReady === undefined) await setup.refreshFeatures()
    if (flow.getSnapshot().target !== state.target) return
    const ready = setup.getSnapshot().features?.gsvReady
    if (ready === undefined) throw new Error('无法检查语音合成资源，请重试。')
    if (!ready) {
      setVoiceInstall('gsv')
      return
    }
    await flow.setReplyVoice(!voiceEnabled)
  }
  const replyVoice = {
    enabled: voiceEnabled,
    disabledReason: voiceDisabledReason,
    hint:
      voiceEnabled && voiceFeature?.ready === false
        ? '语音资源尚未就绪。'
        : (voiceEnabled ? '关闭' : '开启') + '语音合成，影响此对话后续回复，所有设备共享。',
    toggle: toggleReplyVoice
  }
  const commandOptions = isTheatre
    ? []
    : chatCommands({
        state,
        role,
        activeForm,
        backgroundReason: stageLocked
          ? '回放结束后可更换背景。'
          : backgroundAvailable
            ? undefined
            : '舞台就绪后可更换背景。',
        wardrobeReason: stageLocked
          ? '回放结束后可更换服装。'
          : wardrobe && !wardrobe.savingDraft
            ? undefined
            : '舞台就绪后可更换服装。',
        personaReason: personaBusy ? '对话空闲时可切换人格。' : undefined,
        onSwitch: switchCommandChat,
        onClear: clearCommandChat,
        onBackground: () => openBackgroundPicker(true),
        onWardrobe: () => openWardrobePicker(true),
        onForm: chooseStageForm,
        replyVoice,
        sound,
        onReplyLanguage: openReplyLanguage
      })
  const fakeConnection =
    __ENABLE_FAKE_DIAGNOSTICS__ &&
    diagState?.enabled &&
    diagState.fakeServer?.running &&
    state.snapshot?.chat?.meta?.extensions?.diagnostic === true
      ? diagState.fakeServer
      : null
  const usingFakeConnection =
    fakeConnection &&
    state.snapshot?.diagnosticConnection?.connectionId === fakeConnection.connectionId
  const fakeScenarioControl =
    __ENABLE_FAKE_DIAGNOSTICS__ && fakeConnection ? (
      <div className="diag-composer-scenario">
        <FakeScenarioSelect
          compact
          value={
            usingFakeConnection ? (state.snapshot.diagnosticScenarioId ?? 'format_repair') : ''
          }
          disabled={savingFakeScenario || state.sending || !state.snapshot.admission.canGenerate}
          onChange={chooseFakeScenario}
        />
      </div>
    ) : null
  const diagnosticOptions =
    diagState?.enabled && state.settings?.diagnostics?.commandPalette !== false
      ? diagnosticCommands({
          openSnapshot: activeChatId ? () => openDiagnosticsViewer() : null,
          openExport: activeChatId ? () => openDiagnosticsViewer(null, true) : null,
          fillScenario: fillRealScenario,
          fillFakeScenario: usingFakeConnection ? fillFakeScenario : null
        })
      : null
  const currentPlan =
    diagState?.enabled && scenarioPlan?.key === inputKey(state.target) ? scenarioPlan : null
  const stageTools = isTheatre
    ? {
        actors: theatreRoles,
        panel: theatreStage.panel,
        selected: editor?.selected,
        setPanel,
        face,
        canFace: theatreStage.canFace,
        inward: theatreStage.inward,
        degradedNote: theatreStage.degradedNote
      }
    : null
  const replayTurnId = useMemo(() => findReplayTurnId(state.snapshot), [state.snapshot])
  const liveTheatreReply = isTheatre ? lastDialogueEntry(state.snapshot?.chat, now) : null
  const theatreModelControl = theatreChat ? (
    <ModelControl state={state} flow={flow} onConfigure={() => openSettings()} />
  ) : null
  const sidebarChats = useSidebarChats(
    state.chats,
    offline ? platformHost().offline.history : null,
    state.snapshot?.local ? null : state.snapshot?.chat.id
  )
  const missing = sidebarChats.filter(
    (chat) => chat.mode === state.target.tab && chat.participantIssue
  )
  const theatre = sidebarChats.filter(
    (chat) => chat.mode === 'scripted-dialogue' && !chat.participantIssue
  )
  const activeChatPhases = resolveActiveChatPhases(state)
  const hasSingleReplying =
    state.chats.some(
      (chat) => chat.mode === 'single-character' && Boolean(activeChatPhases[chat.id])
    ) || (state.pendingCharacterIds ?? []).length > 0
  const hasTheatreReplying = state.chats.some(
    (chat) => chat.mode === 'scripted-dialogue' && Boolean(activeChatPhases[chat.id])
  )
  const showSingleTabDot = state.target.tab !== 'single-character' && hasSingleReplying
  const showTheatreTabDot = state.target.tab !== 'scripted-dialogue' && hasTheatreReplying
  async function openBranch(id, original) {
    await flow.refreshChats()
    const branch = flow.getSnapshot().chats.find((chat) => chat.id === id)
    if (!branch || flow.getSnapshot().target.chatId !== original) return
    setBranchLink({ id, original })
    flow.selectChat(branch)
  }
  function returnFromBranch() {
    const original = state.chats.find((chat) => chat.id === branchLink?.original)
    if (original) flow.selectChat(original)
    setBranchLink(null)
  }
  function renderDialogPage(page, { id, onDismiss, returnTo }) {
    switch (page.kind) {
      case 'chat-download':
        return <OfflineStorage offline={offline} chat={page.chat} onClose={onDismiss} />
      case 'persona-picker':
        return (
          <PersonaPicker
            state={state}
            flow={flow}
            onClose={onDismiss}
            onManage={manageIdentities}
          />
        )
      case 'characters':
        return (
          <CharacterManager
            client={client}
            roles={state.characters}
            OfflineStorage={OfflineStorage}
            initialId={page.initialId}
            initialTab={page.initialTab}
            initialPersonaId={page.initialPersonaId}
            personas={state.personas}
            personaProblem={state.personaProblem}
            onRefreshPersonas={flow.refreshPersonas}
            focusAffiliation={page.focusAffiliation}
            focusVoice={page.focusVoice}
            active={activeDialog === 'characters'}
            completedJob={completedResource}
            packages={
              setupState.managedCatalog?.groups.find((group) => group.id === 'voices')?.options
            }
            onRefresh={refreshCharacters}
            onClose={onDismiss}
            onOutfits={editOutfits}
            onChat={(characterId) => {
              setExpandedRoleId(characterId)
              flow.newChat(characterId)
              if (mobile) setDrawer(false)
              onDismiss()
              if (rootDialog === 'persona-picker') dismiss(frames[0].id)
            }}
            onEditVoice={showVoiceDetail}
            setup={setup}
            downloads={downloads}
            accelerator={setupState.managedCatalog?.accelerator}
          />
        )
      case 'theatre':
        return (
          <TheatreSetup
            client={client}
            flow={flow}
            roles={state.characters}
            chat={page.chat}
            personalityBusy={Boolean(
              page.chat &&
              (state.snapshot?.activity !== 'idle' ||
                stageState.replayingLine ||
                (currentReplay && !currentReplay.error))
            )}
            close={onDismiss}
            onCreated={mobile ? () => setDrawer(false) : undefined}
          />
        )
      case 'android-download':
        return <AndroidDownload onBack={onDismiss} />
      case 'settings':
        return (
          <SettingsPanel
            entry={page.entry}
            client={client}
            flow={flow}
            state={state}
            applicationUpdate={applicationUpdate}
            setup={setup}
            setupState={setupState}
            onClose={onDismiss}
            downloads={downloads}
            onAndroidDownload={showAndroidDownload}
            onShowDownloads={showResourceDownloads}
            onStorageDownloads={showStorageDownloads}
            onManageStoredCharacter={manageStoredCharacter}
            realScenarios={{
              canFill: !isTheatre && Boolean(state.target.characterId),
              canPrepare:
                !isTheatre &&
                Boolean(activeChatId) &&
                Boolean(state.snapshot?.admission.canGenerate),
              onFill: (scenario) => {
                fillRealScenario(scenario)
                onDismiss()
              },
              onPrepare: (scenario) =>
                client.diagnostics.prepareScenario(activeChatId, scenario.id),
              onCreate: async (scenario) => {
                await openRealScenario(scenario)
                onDismiss()
              }
            }}
          />
        )
      case 'diagnostics':
        return (
          <DiagnosticsViewer
            client={client}
            chatId={page.chatId}
            turnIds={
              state.snapshot?.chat?.id === page.chatId
                ? state.snapshot.chat.turns.map((turn) => turn.id)
                : []
            }
            initialTurnId={page.turnId ?? null}
            initialExportMode={page.exportMode}
            onClose={onDismiss}
          />
        )
      case 'outfits':
        return (
          <StageResources
            initial={page.target}
            client={client}
            jobs={downloads.backgrounds}
            backgroundMirror={state.settings?.downloads?.backgrounds}
            outfitJobs={downloads.outfits}
            onClose={onDismiss}
            onDownloads={showStageDownloads}
            onApply={stageLocked ? null : applyManagedBackground}
            onPreview={setGalleryPreview}
            current={currentBackground}
            active={!stageCovered && id === frames.at(-1)?.id}
          >
            <OutfitManager
              renderPortrait={renderPortrait}
              client={client}
              roles={state.characters}
              initial={page.target}
              currentChat={
                !stageLocked &&
                role && {
                  characterId: role.id,
                  formId: activeForm,
                  modelId:
                    selection?.modelOverrides?.[activeForm] ?? state.draftOutfit?.model?.id ?? null
                }
              }
              onClose={onDismiss}
              onTry={(characterId, formId, model) =>
                tryManagedOutfit(characterId, formId, model, onDismiss)
              }
              onDeleted={removeDraftOutfit}
              jobs={downloads.outfits}
              onShowDetail={showOutfitDetail}
              onAffiliationSaved={refreshAffiliation}
            />
          </StageResources>
        )
      case 'downloads':
        return (
          <DownloadCenter
            client={client}
            setup={setup}
            downloads={downloads}
            initial={page.category}
            returnTo={returnTo}
            roles={state.characters}
            onClose={onDismiss}
            onOutfit={viewInstalledOutfit}
            onBackground={() => showBackgrounds('installed')}
            onResource={viewInstalledResource}
            onMirrors={showDownloadMirrors}
          />
        )
      case 'voice-editor':
      case 'outfit-detail':
        return page.render(onDismiss)
    }
  }
  return (
    <>
      <main
        className="home-page"
        data-offline={offline || undefined}
        data-story={story || undefined}
        data-sidebar-hidden={(mobile ? !drawer : sidebarHidden) || undefined}
        data-stage-input={
          (mobileNormal && !historyOpen && !drawer && !pickerOpen && !rootDialog) || undefined
        }
        data-drawer={(mobile && drawer) || undefined}
        data-clean={(mobile && clean) || undefined}
        data-picker={(mobile && pickerOpen) || undefined}
        data-full={sheet.full || undefined}
        data-back-step={
          mobile
            ? [
                state.target.chatId,
                state.target.characterId,
                drawer,
                clean,
                pickerOpen,
                story,
                railOpen,
                mobileTools,
                sheet.snap
              ].join('/')
            : undefined
        }
        data-back-records={mobileNormal && !mobileTools && historyOpen ? sheet.snap : undefined}
        data-writing={(mobile && story && editorVisible) || undefined}
        aria-label="数字小祥主页"
        inert={startupPending}
      >
        <Tabs value={state.target.tab} onValueChange={flow.setTab} activationMode="manual" asChild>
          <aside
            className="home-sidebar"
            inert={mobile && !drawer}
            onClick={mobile ? onNavigationClick : undefined}
          >
            <div className="home-brand">
              <img src={logo} alt="" width="40" height="40" />
              <img src={wordmark} alt="数字小祥" width="132" height="38" />
              <Button
                variant="ghost"
                size="icon-sm"
                ref={collapse}
                aria-label="收起侧栏"
                title="收起侧栏"
                onClick={toggleSidebar}
              >
                <PanelLeftClose />
              </Button>
            </div>
            {ComputerMenu && <ComputerMenu connected={setupState.connected} stage={stage} />}
            {OfflineStatus && <OfflineStatus />}

            <TabList className="home-tabs" aria-label="对话类型">
              <Tab
                value="single-character"
                data-replying={showSingleTabDot ? 'true' : undefined}
                aria-description={showSingleTabDot ? '有对话正在回复' : undefined}
                title={showSingleTabDot ? '有对话正在回复' : undefined}
              >
                对话
                {showSingleTabDot && <span className="home-tab-activity-dot" aria-hidden="true" />}
              </Tab>
              <Tab
                value="scripted-dialogue"
                data-replying={showTheatreTabDot ? 'true' : undefined}
                aria-description={showTheatreTabDot ? '有小剧场正在生成或演出' : undefined}
                title={showTheatreTabDot ? '有小剧场正在生成或演出' : undefined}
              >
                小剧场
                {showTheatreTabDot && <span className="home-tab-activity-dot" aria-hidden="true" />}
              </Tab>
            </TabList>
            <nav
              ref={navigation}
              onScroll={rememberScroll}
              className="home-navigation"
              aria-label="角色与对话"
            >
              {state.loading && (
                <p className="home-empty" role="status">
                  正在读取对话…
                </p>
              )}
              <TabPanel className="home-tab-panel" value="single-character">
                {!state.loading && (
                  <CharacterGroups
                    state={sidebarChats === state.chats ? state : { ...state, chats: sidebarChats }}
                    activeChatPhases={activeChatPhases}
                    activeFormId={isTheatre ? null : activeForm}
                    renderPortrait={renderPortrait}
                    retryPortrait={Boolean(
                      platformHost().resourceCache && stageState.modelsSettled
                    )}
                    flow={flow}
                    client={client}
                    expandedRoleId={activeExpandedRoleId}
                    onExpandChange={setExpandedRoleId}
                    onDelete={setDeleting}
                    onDownload={downloadChat}
                    onAffiliation={openAffiliation}
                  />
                )}
              </TabPanel>
              <TabPanel className="home-tab-panel" value="scripted-dialogue">
                {!state.loading && (
                  <>
                    <Button
                      variant="ghost"
                      className="home-new-theatre"
                      disabled={offline}
                      onClick={() => setupTheatre(null)}
                    >
                      <Plus size={15} aria-hidden="true" />
                      新建小剧场
                    </Button>
                    {theatre.map((chat) => (
                      <ChatItem
                        key={chat.id}
                        chat={chat}
                        replyPhase={activeChatPhases[chat.id] ?? null}
                        selected={state.target.chatId === chat.id}
                        flow={flow}
                        onDelete={setDeleting}
                        onDownload={downloadChat}
                        roles={state.characters}
                        client={client}
                        liveReply={state.snapshot?.chat.id === chat.id ? liveTheatreReply : null}
                        preferChinese={state.settings?.display?.preferChinesePreview}
                      />
                    ))}
                    {!theatre.length && <p className="home-empty">还没有小剧场记录</p>}
                  </>
                )}
              </TabPanel>
              {missing.length > 0 && (
                <section className="missing-chats">
                  <h2>角色缺失的对话</h2>
                  {missing.map((chat) => (
                    <ChatItem
                      key={chat.id}
                      chat={chat}
                      replyPhase={activeChatPhases[chat.id] ?? null}
                      preferChinese={state.settings?.display?.preferChinesePreview}
                      selected={state.target.chatId === chat.id}
                      flow={flow}
                      onDelete={setDeleting}
                      onDownload={downloadChat}
                      roles={state.characters}
                      client={client}
                    />
                  ))}
                </section>
              )}
            </nav>
            {offline && drawer && missingHint && (
              <div className="offline-missing-hint" role="status">
                连接电脑后即可查看
              </div>
            )}
            <div className="home-sidebar-footer">
              <NoticeStack
                client={client}
                notices={state.notices}
                onDismiss={flow.dismiss}
                onSettings={openSettings}
              />
              <div className="home-sidebar-tasks">
                <DownloadButton downloads={downloads} onClick={showDownloads} />
                <UpdateButton
                  update={applicationUpdate.update}
                  onClick={() => openSettings('application', 'update')}
                />
              </div>
              <div className="home-sidebar-actions">
                <Button
                  variant="ghost"
                  className="home-settings"
                  aria-haspopup="dialog"
                  disabled={offline}
                  onClick={() => openCharacters()}
                >
                  <Users size={16} />
                  角色管理
                </Button>
                <Button
                  variant="ghost"
                  className="home-settings"
                  aria-haspopup="dialog"
                  onClick={() => openSettings(mobile ? 'directory' : 'connections')}
                >
                  <Settings size={16} />
                  设置
                </Button>
              </div>
            </div>
          </aside>
        </Tabs>
        {mobileNormal && (
          <button
            aria-label="关闭对话列表"
            className="mobile-shade"
            disabled={!drawer}
            onClick={toggleSidebar}
          />
        )}
        <section
          className="home-stage"
          inert={mobile && drawer}
          onPointerDownCapture={manualStage || mobile ? startStagePress : undefined}
          onPointerMoveCapture={manualStage || mobile ? trackStagePress : undefined}
          onPointerCancelCapture={() => {
            stagePress.current = null
          }}
          onPointerUpCapture={mobile && story ? clickStoryStage : undefined}
          onPointerUp={mobileNormal ? clickStoryStage : undefined}
          onClick={!mobile && manualStage ? clickStoryStage : undefined}
          aria-label="角色舞台"
          ref={stageElement}
          tabIndex={-1}
          style={story ? undefined : stageThemeStyle}
          data-has-role-theme={!story && stageThemeStyle ? 'true' : undefined}
        >
          {mobileNormal && (
            <>
              <div className="mobile-actions">
                <StageMuteButton sound={sound} />
                <button className="mobile-story" aria-label="剧情" onClick={enterStory}>
                  <Clapperboard size={17} />
                  <span>剧情</span>
                </button>
                {!sheet.full && (
                  <button
                    className="mobile-stage-tools"
                    {...shortcuts}
                    aria-label="舞台工具"
                    aria-expanded={mobileTools || pickerOpen}
                    onClick={() => {
                      if (pickerOpen) {
                        if (pickerDismiss.current) {
                          pickerDismiss.current()
                          return
                        }
                        closeWardrobe()
                        closeBackground()
                        setStageEditor(null)
                        setMobileTools(false)
                      } else setMobileTools((old) => !old)
                    }}
                  >
                    <SlidersHorizontal size={19} />
                  </button>
                )}
              </div>
              <button type="button" className="mobile-grip" {...sheet.handle}>
                <span />
              </button>
            </>
          )}
          {mobile && story && (
            <div className="mobile-rotate">
              横屏观看剧情<button onClick={exitStory}>退出</button>
            </div>
          )}
          {!story && (mobile ? !drawer : sidebarHidden) && (
            <div className={ComputerMenu ? 'phone-tools' : 'sidebar-holder'}>
              <Button
                variant="ghost"
                size="icon"
                ref={restore}
                className="sidebar-restore"
                aria-label="展开侧栏"
                title="展开侧栏"
                onClick={toggleSidebar}
              >
                <PanelLeftOpen />
              </Button>
              {ComputerMenu && !clean && (
                <NetworkLabel connected={setupState.connected} computer={platformHost().computer} />
              )}
            </div>
          )}
          {LocalLooks && (lookPanel || preview) && (
            <LocalLooks
              story={story}
              panel={lookPanel}
              onClose={() => setLookPanel(null)}
              target={state.target}
              actors={state.snapshot?.chat.characterIds ?? [state.target.characterId]}
              preview={preview}
              change={setLocalLook}
            />
          )}
          <LaboratoryOverlays stage={stage} />
          {mobile && !offline && !pickerOpen && undoLook?.target === state.target && (
            <div role="status" className="mobile-look-undo">
              {undoLook.label}
              <button onClick={restoreLook}>撤销</button>
            </div>
          )}
          <StageBackdrop
            onLight={lighting.setScene}
            story={story}
            client={client}
            asset={backgroundKnown ? (currentBackground ?? null) : undefined}
            onStartupReady={startupPending ? setDecodedBackground : undefined}
          />
          {stagePreview !== null && (
            <StageBackgroundPreview
              onLight={lighting.setPreview}
              key={frames.at(-1)?.id ?? 'picker'}
              story={story}
              client={client}
              candidate={stagePreview}
              onReady={stagePreview === pickerPreview ? setReadyPreview : undefined}
            />
          )}
          <div
            className="home-canvas"
            ref={canvas}
            data-stage-state={stageState.loading ? 'loading' : 'ready'}
          />
          <div
            style={{ '--dim-opacity': lighting.dim }}
            className={stageState.text ? 'stage-scrim active' : 'stage-scrim'}
          />
          {(stageState.actors ?? [stageState]).map(
            (actor, i) =>
              (actor.waitingFrame || (actor.missingModel && offline && !actor.hasModel)) &&
              !actor.problem && (
                <div className="actor-feedback" key={i} data-slot={isTheatre ? i : undefined}>
                  {actor.missingModel && offline ? (
                    <span className="stage-wait" role="status">
                      模型未下载
                    </span>
                  ) : (
                    <StageWait offline={offline} actor={actor} />
                  )}
                </div>
              )
          )}
          {PendingText && !historyOpen && !clean && (
            <PendingText
              chatId={activeChatId}
              collapsed
              open={() => {
                showHistory()
                requestAnimationFrame(() =>
                  document.querySelector('.pending-text')?.scrollIntoView({ block: 'end' })
                )
              }}
            />
          )}
          {stageState.problem && (
            <div className="home-stage-status" role="alert">
              {stageState.problem}
              {stageState.canRetryModel && (
                <Button size="sm" variant="ghost" onClick={() => stage.current?.retryModel()}>
                  重试
                </Button>
              )}
            </div>
          )}
          {!ComputerMenu && !offline && setupState.connectionProblem && (
            <div className="home-connection" role="status">
              {setupState.connectionProblem}
            </div>
          )}
          {isTheatre && !state.loading && !state.target.chatId && (
            <section className="theatre-empty-card" aria-label="小剧场引导">
              <div className="theatre-empty-icon" aria-hidden="true">
                <Theater size={24} />
              </div>
              <h2>双人小剧场</h2>
              <p>
                {theatre.length
                  ? '从左侧选择一场记录，或新建一场双人对话。'
                  : '挑选两位角色与相处情境，自动生成并演绎整场对话。'}
              </p>
              <Button disabled={offline} onClick={() => setupTheatre(null)}>
                <Plus size={16} aria-hidden="true" />
                {theatre.length ? '创建新小剧场' : '创建第一场小剧场'}
              </Button>
            </section>
          )}
          {theatreStage?.panel === 'position' && (
            <TheatrePositions
              actors={theatreRoles}
              selected={editor.selected}
              choose={chooseSide}
              stage={stage}
              save={saveFrame}
            />
          )}
          {story && (
            <StoryRail
              mobile={mobile}
              sound={sound}
              key={state.target.chatId}
              reminders={reminders}
              chatId={state.target.chatId}
              client={client}
              expanded={railOpen}
              stageSlot={setStorySlot}
              picking={mobile && (pickerOpen || !!lookPanel)}
              onExpand={toggleRail}
              onHide={mobile ? hideStoryInterface : undefined}
              onExit={exitStory}
              onLog={showHistory}
              toolsOpen={toolsOpen}
              onTools={openStageTools}
              auto={liveAuto || auto}
              canToggleAuto={!liveAuto}
              onAuto={toggleStoryAuto}
              canReplay={Boolean(replayTurnId)}
              replaying={replaying}
              onReplay={toggleStoryReplay}
              onSetup={
                !offline && theatreChat && !state.snapshot?.activeTurnId
                  ? () => setupTheatre(theatreChat)
                  : null
              }
            />
          )}
          {(story
            ? toolsOpen || (mobile && (railOpen || pickerOpen))
            : !mobile || pickerOpen || (mobileTools && !sheet.full)) && (
            <StageToolbar
              storySlot={mobile && story ? storySlot : null}
              pickerDismiss={mobile ? pickerDismiss : null}
              sound={sound}
              key={story ? 'story' : 'normal'}
              story={story}
              mobile={mobile}
              adjusted={stageState.mobileAdjusted}
              onHide={() => {
                setMobileTools(false)
                setClean(true)
              }}
              expanded={mobile || toolbarExpanded}
              setExpanded={mobile ? setMobileTools : setToolbarExpanded}
              initialAnchor={story ? null : toolAnchor}
              historyVisible={desktopPanel}
              onPlace={rememberToolAnchor}
              locked={stageLocked}
              onExpand={enterStory}
              onRestorePickerFocus={restorePickerFocus}
              target={state.target}
              localPicker={offline ? setLookPanel : null}
              wardrobe={wardrobe}
              background={{
                client,
                current: currentBackground,
                available: backgroundAvailable,
                open: backgroundTarget === state.target,
                close: closeBackground,
                suspended: backgroundSuspended,
                toggle: toggleBackgroundPicker,
                onPreview: setPickerPreview,
                readyId: readyPreview,
                onApplied: undoBackground,
                onApply: flow.chooseBackground,
                onManage: () => showBackgrounds()
              }}
              theatre={offline ? null : stageTools}
              onZoom={zoomModel}
              onReset={resetModel}
            />
          )}
          <div className="home-bottom">
            {story ? (
              <StoryCaption
                subtitles={subtitles}
                state={stageState}
                chat={subtitleChat}
                manual={(replayingTurn || mobile) && !auto}
                advance={advanceStory}
                mobile={mobile}
                mobileReply={mobile && storyInputHandleVisible ? toggleEditor : undefined}
                writing={mobile && editorVisible}
                draft={Boolean(state.draft)}
              />
            ) : (
              <Subtitle
                onUnmute={mobile ? sound.toggle : undefined}
                docked={historyOpen}
                pending={state.snapshot?.synthesizingLines?.includes(stageState.lineId)}
                speakerColor={speakerColor}
                subtitles={subtitles}
                state={stageState}
                chat={subtitleChat}
                theatre={isTheatre}
                replayingTurn={Boolean(currentReplay && !currentReplay.error)}
                onToggleReplay={toggleStageReplay}
              />
            )}
            {story && currentReplay?.error && !isTheatre && (
              <p className="composer-problem" role="alert">
                {currentReplay.error}
              </p>
            )}
            {isTheatre && <InteractionCards active={activeInteraction} client={client} now={now} />}
            {theatreChat && <ThinkingConflict flow={flow} />}
            {theatreChat && (
              <TheatreActions
                offline={offline}
                story={story}
                snapshot={state.snapshot}
                sending={state.sending}
                problem={state.problem ?? currentReplay?.error}
                confirming={replaceTarget?.target === state.target}
                canReplay={Boolean(replayTurnId)}
                replaying={Boolean(currentReplay && !currentReplay.error)}
                canGenerate={
                  !offline &&
                  hasConnection(state) &&
                  state.snapshot.admission.canGenerate &&
                  !flow.input().savingModel &&
                  !flow.reasoningState().conflict
                }
                modelControl={offline ? null : theatreModelControl}
                cancel={() => setReplaceTarget(null)}
                configure={() => setupTheatre(theatreChat)}
                replay={() => playHistoryTurn(replayTurnId)}
                stop={flow.stop}
                generate={generateTheatre}
              />
            )}
            {!isTheatre &&
              (activeInteraction.item ? (
                <InteractionCards active={activeInteraction} client={client} now={now} />
              ) : (
                <Composer
                  offline={offline}
                  offlineHint={networkHint}
                  mobile={mobile}
                  keepKeyboard={sheet.full}
                  onRecordingChange={onRecordingChange}
                  story={story}
                  compact={story && !editorVisible}
                  onFocus={story ? () => setWriting(true) : undefined}
                  identityControl={(dismiss) => (
                    <IdentityButton
                      mobile={mobile}
                      state={state}
                      flow={flow}
                      onOpen={() => {
                        dismiss?.()
                        openIdentity()
                      }}
                    />
                  )}
                  diagnosticsControl={
                    diagState?.enabled && activeChatId ? (
                      <ComposerDiagnosticsMenu
                        key={activeChatId}
                        captureEnabled={chatDiag.captureEnabled}
                        disabled={state.sending}
                        onToggleCapture={handleToggleChatCapture}
                        onOpenViewer={() => openDiagnosticsViewer(null)}
                      />
                    ) : null
                  }
                  fakeConnection={fakeConnection}
                  savingFakeScenario={savingFakeScenario}
                  fakeScenarioControl={fakeScenarioControl}
                  state={state}
                  flow={flow}
                  asrReady={Boolean(setupState.features?.asrReady)}
                  onVoiceInstall={openAsrInstall}
                  onConfigure={() => openSettings()}
                  onSend={sendMessage}
                  replyVoice={replyVoice}
                  commandOptions={commandOptions}
                  diagnosticOptions={diagnosticOptions}
                  scenarioProgress={
                    currentPlan &&
                    (currentPlan.scenario.steps.length > 1 ||
                      currentPlan.scenario.workspaceFiles?.length > 0) ? (
                      <div className="diag-popover-row" role="group" aria-label="诊断剧本进度">
                        <span>
                          {currentPlan.scenario.title}
                          {currentPlan.scenario.steps.length > 1
                            ? ` · 步骤 ${currentPlan.stepIndex + 1} / ${currentPlan.scenario.steps.length}`
                            : ''}
                        </span>
                        <div className="diag-viewer-actions">
                          {currentPlan.scenario.workspaceFiles?.length > 0 && activeChatId && (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={fillingScenario || state.sending}
                              onClick={() =>
                                void client.diagnostics
                                  .prepareScenario(activeChatId, currentPlan.scenario.id)
                                  .catch((error) => flow.update({ problem: error.message }))
                              }
                            >
                              准备测试文件
                            </Button>
                          )}
                          {currentPlan.stepIndex + 1 < currentPlan.scenario.steps.length && (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={
                                !activeChatId ||
                                !currentPlan.sent ||
                                fillingScenario ||
                                state.sending ||
                                !state.snapshot?.admission.canGenerate
                              }
                              onClick={fillNextScenarioStep}
                            >
                              填入下一步
                            </Button>
                          )}
                        </div>
                      </div>
                    ) : null
                  }
                />
              ))}
          </div>
          {!mobile && storyInputHandleVisible && (
            <button
              type="button"
              className="story-input-handle"
              data-open={editorVisible || undefined}
              data-draft={Boolean(!editorVisible && state.draft) || undefined}
              aria-label={editorVisible ? '收起输入框' : '展开输入框'}
              aria-expanded={editorVisible}
              title={editorVisible ? '收起输入框' : state.draft ? '继续编辑' : '展开输入框'}
              onClick={toggleEditor}
            >
              <span className="story-input-bar" aria-hidden="true" />
              <span className="story-input-cue" aria-hidden="true">
                {editorVisible ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
              </span>
            </button>
          )}
          {story && historyOpen && (
            <StoryLog
              sound={sound}
              snapshot={state.snapshot}
              characters={state.characters}
              now={now}
              onClose={hideHistory}
              play={playHistoryAudio}
              onReplayTurn={replayFromStoryLog}
            />
          )}
          {(mobile ? sheet.present : desktopPanel) && (
            <HistoryPanel
              mobile={mobile}
              closing={!historyOpen}
              playingKey={stageState.lineKey}
              signal={subtitles.signal}
              reading={reading}
              sound={sound}
              tab={historyTab}
              setTab={setHistoryTab}
              reminders={reminders}
              showModelThinking={
                !!state.settings?.display && state.settings.display.showModelThinking !== false
              }
              key={state.target.chatId ?? 'blank'}
              onConflict={flow.acceptConflict}
              trackEdit={flow.trackEdit}
              snapshot={state.snapshot}
              characters={state.characters}
              now={now}
              client={client}
              onBranch={openBranch}
              returnFromBranch={branchLink?.id === state.target.chatId ? returnFromBranch : null}
              onClose={hideHistory}
              onPlayAudio={playHistoryAudio}
              onPlayTurn={playHistoryTurn}
              turnReplay={currentReplay}
              diagnostics={
                diagState?.enabled
                  ? {
                      showSummary: Boolean(diagState.showUsageSummary),
                      runs: chatDiag.runs,
                      onInspect: openDiagnosticsViewer
                    }
                  : null
              }
            />
          )}
          {!story && !historyOpen && (
            <>
              {reminders.length > 0 && (
                <Button
                  variant="ghost"
                  className="history-handle reminder-handle"
                  aria-label={`查看提醒（${reminders.length}）`}
                  title="查看提醒"
                  onClick={showReminders}
                >
                  <ReminderBell count={reminders.length} />
                </Button>
              )}
              {!mobile && (
                <Button
                  className="history-handle"
                  variant="ghost"
                  aria-label="展开聊天记录"
                  onClick={showHistory}
                >
                  <ChevronLeft />
                </Button>
              )}
            </>
          )}
        </section>
        {deleting && (
          <DeleteDialog
            chat={deleting}
            current={state.chats.find((chat) => chat.id === deleting.id)}
            problem={state.problem}
            onCancel={cancelDelete}
            onConfirm={confirmDelete}
          />
        )}
        {voiceInstall && (
          <VoiceInstallDialog
            kind={voiceInstall}
            onCancel={cancelVoiceInstall}
            onConfirm={goToVoiceDownload}
          />
        )}
      </main>
      <DialogNavigator frames={frames} dismiss={dismissDialog} renderPage={renderDialogPage} />
    </>
  )
}
