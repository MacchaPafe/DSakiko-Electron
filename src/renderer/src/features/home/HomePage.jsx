import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Pencil,
  Plus,
  Settings,
  Square,
  Theater,
  Trash2,
  Users,
  Volume2,
  VolumeX
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { CommandPalette } from '../../components/ui/CommandPalette.jsx'
import { DialogNavigator } from '../../components/ui/DialogNavigator.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { Tabs, TabList, Tab, TabPanel } from '../../components/ui/segmented-tabs.jsx'
import { useDialogNavigation } from '../../components/ui/use-dialog-navigation.js'
import { isReplayableDialogue, lastDialogueEntry } from '../../../../shared/chat-history.js'
import logo from '../../assets/welcome/logo.svg'
import wordmark from '../../assets/welcome/wordmark.svg'
import { desktopHost } from '../../host/desktop.js'
import { CharacterAvatar } from './CharacterAvatar.jsx'
import { HomeFlow, hasConnection, inputKey, missingModel, selectedModel } from './home-flow.js'
import { diagnosticCommands } from '../diagnostics/diagnostic-commands.js'
import { FakeScenarioSelect } from '../diagnostics/FakeScenarioSelect.jsx'
import { StageController, SubtitleProgress } from './stage-controller.js'
import { resolveTheatreStageState } from './theatre-stage.js'
import { TheatreActions, TheatreSetup } from './TheatreSetup.jsx'
import { TheatrePositions } from './TheatrePositions.jsx'
import { StageBackdrop, StageBackgroundPreview, StageResources } from './BackgroundGallery.jsx'
import { StoryCaption, StoryRail, StoryLog } from './StoryStage.jsx'
import { StageToolbar } from './StageToolbar.jsx'
import { ToolMenu, ThinkingPicker, ThinkingConflict } from './ToolControls.jsx'
import { InteractionCards } from './InteractionCards.jsx'
import { useActiveInteraction } from './use-active-interaction.js'
import { useRevealClock } from './use-reveal-clock.js'
import { AttachmentList, AddAttachments } from './AttachmentList.jsx'
import { PlayingSubtitle, SubtitleText } from './DialogueMarkdown.jsx'
import { pendingReminders } from '../../../../shared/reminders.js'
import { ReminderBell } from './Reminders.jsx'
import { HistoryPanel } from './HistoryPanel.jsx'
import { NoticeStack } from './NoticeStack.jsx'
import { UpdateButton } from './UpdateButton.jsx'
import { DownloadCenter } from './DownloadCenter.jsx'
import { useDownloadJobs } from './download-jobs.js'
import { DeleteDialog } from './DeleteDialog.jsx'
import { ClearChatConfirmation } from './ClearChatConfirmation.jsx'
import { chatCommands, characterChats } from './chat-commands.js'
import { useComposerCommands } from './use-composer-commands.js'
import { CharacterManager } from '../characters/CharacterManager.jsx'
import { IdentityButton, PersonaPicker } from '../personas/PersonaPicker.jsx'
import { OutfitManager } from './OutfitManager.jsx'
import { VoiceInput, VoiceInstallDialog } from './VoiceInput.jsx'
import { SettingsPanel } from '../settings/SettingsPanel.jsx'
import { useApplicationUpdate } from '../settings/use-application-update.js'
import { ComposerDiagnosticsMenu, DiagnosticsViewer } from '../diagnostics/DiagnosticsViewer.jsx'
import { ResourceDownloadConfirmation } from '../settings/Resources.jsx'
import {
  characterSidebarGroupVars,
  characterStageThemeVars,
  resolveCharacterThemeColor
} from '../../styles/character-theme.js'
import './home.css'

/* global __ENABLE_FAKE_DIAGNOSTICS__ */

const storyControls =
  'button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="menu"], [role="dialog"], [popover], .home-composer, .interaction-card, .story-rail'

/** @typedef {{kind: 'characters', initialId?: string, focusAffiliation?: boolean, initialTab?: 'roles'|'personas', initialPersonaId?: string} | {kind: 'settings', entry: {section: string, target?: string}} | {kind: 'resource', target: string, formId?: string} | {kind: 'outfits', target: {characterId: string, formId: string, tab?: string, section?: string, backgroundTab?: string}} | {kind: 'theatre', chat: import('../../../../shared/contracts/conversation.js').Chat|null} | {kind: 'downloads', category: 'all'|'resources'|'outfits'|'backgrounds'} | {kind: 'outfit-detail', render: (onClose: () => void) => import('react').ReactNode}} HomeDialogContent */
/** @typedef {HomeDialogContent & import('../../components/ui/use-dialog-navigation.js').DialogPage} HomeDialogPage */

function downloadPage(category) {
  return { kind: 'downloads', title: '下载中心', layout: 'download-center', category }
}

/** 侧边栏回复加载提示文案；仅用于首次生成活跃轮次，不含历史回放。 */
const SIDEBAR_REPLY_LABELS = {
  sending: '正在发送…',
  generation: '正在生成回复…',
  speech: '正在合成语音…',
  presentation: '正在播放回复…'
}

/**
 * 合并后端全局活跃对话与当前窗口本地状态，得到每个正在首次生成回复的对话阶段。
 * @param {import('./home-flow.js').HomeState} state 主页状态快照。
 * @returns {Record<string, 'sending' | 'generation' | 'speech' | 'presentation'>} 对话 ID 到当前阶段的映射。
 */
function resolveActiveChatPhases(state) {
  const phases = { ...(state.activeChats ?? {}) }
  for (const chatId of state.pendingChatIds ?? []) {
    if (!phases[chatId]) phases[chatId] = 'sending'
  }
  const snapshot = state.snapshot
  const snapshotChatId = snapshot?.chat?.id
  if (snapshotChatId) {
    const activeExecution = snapshot.activeTurnId
      ? snapshot.executions.find((item) => item.turnId === snapshot.activeTurnId)
      : null
    if (activeExecution?.state === 'running') {
      let phase = activeExecution.phase ?? 'generation'
      if (snapshot.activity === 'presenting' && phase === 'generation') phase = 'presentation'
      phases[snapshotChatId] = phase
    } else if (
      snapshot.activeTurnId &&
      activeExecution &&
      activeExecution.state !== 'running' &&
      !(state.pendingChatIds ?? []).includes(snapshotChatId)
    ) {
      // 用户点击停止后 snapshot 可能早于全局活动订阅到达，优先立刻撤下加载动画。
      delete phases[snapshotChatId]
    }
  }
  return phases
}

function ChatItem({
  chat,
  selected,
  flow,
  onDelete,
  roles,
  client,
  liveReply,
  replyPhase = null,
  preferChinese = true
}) {
  function select() {
    flow.selectChat(chat)
  }
  function remove() {
    onDelete(chat)
  }
  const now = useRevealClock(chat.lastReplyRevealAt ? [{ revealAt: chat.lastReplyRevealAt }] : [])
  const original = liveReply?.line.text ?? chat.lastReply
  const translation = liveReply ? liveReply.translation : chat.lastReplyTranslation
  let preview = (preferChinese && translation) || original
  if (!liveReply && chat.lastReplyRevealAt > now) preview = '正在抽签'
  const theatre = chat.mode === 'scripted-dialogue'
  const actors = theatre
    ? (chat.characterIds ?? []).map(
        (id) =>
          roles?.find((item) => item.id === id) ?? {
            id,
            displayName: chat.characterNames?.[id] ?? id
          }
      )
    : []
  const replyLabel = replyPhase ? (SIDEBAR_REPLY_LABELS[replyPhase] ?? '正在回复…') : null
  const rowClass =
    'home-chat-row' + (theatre ? ' theatre-chat-row' : '') + (selected ? ' selected' : '')
  return (
    <div className={rowClass} data-replying={replyLabel ? 'true' : undefined}>
      <button
        onClick={select}
        aria-current={selected ? 'page' : undefined}
        aria-description={replyLabel ?? undefined}
        title={replyLabel ?? undefined}
      >
        {theatre ? (
          <>
            <span className="theatre-chat-avatars" aria-hidden="true">
              {actors.slice(0, 2).map((actor) => (
                <CharacterAvatar
                  key={actor.id}
                  role={actor}
                  client={client}
                  size={26}
                  className="theatre-chat-avatar"
                />
              ))}
            </span>
            <span className="theatre-chat-meta">
              <span className="theatre-chat-title-row">
                {replyLabel && <span className="home-reply-spinner" aria-hidden="true" />}
                <span className="theatre-chat-title">{chat.title}</span>
              </span>
              <span className="theatre-chat-preview">{preview || '尚未生成剧本'}</span>
            </span>
          </>
        ) : (
          <span className="home-chat-content">
            {replyLabel && <span className="home-reply-spinner" aria-hidden="true" />}
            <span className="home-chat-preview">{preview || '暂无回复'}</span>
          </span>
        )}
      </button>
      <Button
        className="home-chat-delete"
        size="icon-sm"
        variant="ghost"
        onClick={remove}
        aria-label={'删除对话：' + chat.title}
      >
        <Trash2 size={14} />
      </Button>
    </div>
  )
}
function CharacterGroup({
  role,
  activeFormId,
  state,
  activeChatPhases,
  flow,
  client,
  expanded,
  onToggle,
  onDelete,
  onAffiliation
}) {
  const active = state.target.characterId === role.id
  const listId = useId()
  const unconfirmed = role.bangDreamId === undefined
  const groupThemeColor = resolveCharacterThemeColor(role, active ? activeFormId : null)
  const groupThemeStyle = characterSidebarGroupVars(groupThemeColor)
  const chats = characterChats(state.chats, role.id)
  const activeChatPhase =
    chats.map((chat) => activeChatPhases[chat.id]).find(Boolean) ??
    ((state.pendingCharacterIds ?? []).includes(role.id) ? 'sending' : null)
  // 展开状态下由具体对话条目承接加载动画，折叠后改由角色卡给出轻量提示，避免上下重复转圈。
  const collapsedReplyLabel =
    !expanded && activeChatPhase ? (SIDEBAR_REPLY_LABELS[activeChatPhase] ?? '正在回复…') : null
  function toggle(event) {
    onToggle(role.id, event.currentTarget)
  }
  function create() {
    flow.newChat(role.id)
  }
  function affiliation() {
    onAffiliation(role)
  }
  return (
    <section
      className="home-role-group"
      style={groupThemeStyle}
      data-has-role-theme={groupThemeStyle ? 'true' : undefined}
    >
      <div className="home-role-header">
        <button
          className={'home-role' + (expanded ? ' selected' : '')}
          aria-current={active ? 'true' : undefined}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-description={collapsedReplyLabel ?? undefined}
          title={collapsedReplyLabel ?? undefined}
          data-replying={collapsedReplyLabel ? 'true' : undefined}
          onClick={toggle}
        >
          <CharacterAvatar role={role} client={client} />
          <span className="home-role-name-wrap">
            <span className="home-role-name">{role.name ?? role.displayName}</span>
            {collapsedReplyLabel && (
              <span className="home-reply-spinner home-role-reply-spinner" aria-hidden="true" />
            )}
          </span>
          <ChevronRight className="home-role-chevron" size={16} aria-hidden="true" />
        </button>
        <Button
          className="home-role-affiliation"
          variant="ghost"
          size="icon-xs"
          data-unconfirmed={unconfirmed || undefined}
          aria-label={
            (unconfirmed ? '确认角色归属：' : '编辑角色：') + (role.name ?? role.displayName)
          }
          title={unconfirmed ? '确认角色归属' : '编辑角色'}
          onClick={affiliation}
        >
          {unconfirmed ? (
            <span className="home-role-unconfirmed-badge">待关联</span>
          ) : (
            <Pencil size={14} />
          )}
        </Button>
      </div>
      {/* 收起时保留列表布局供过渡使用，并立即移除内部控件的焦点与交互。 */}
      <div
        className="home-role-disclosure"
        data-expanded={expanded}
        id={listId}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div className="home-role-disclosure-clip">
          <div className="home-role-chats">
            <Button variant="ghost" className="home-new-chat" onClick={create}>
              <Plus size={14} />
              新对话
            </Button>
            {chats.map((chat) => (
              <ChatItem
                key={chat.id}
                chat={chat}
                replyPhase={activeChatPhases[chat.id] ?? null}
                preferChinese={state.settings?.display?.preferChinesePreview}
                selected={state.target.chatId === chat.id}
                flow={flow}
                onDelete={onDelete}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

/** @typedef {{button: HTMLButtonElement, list: HTMLElement, nav: HTMLElement, offset: number}} RoleScrollAnchor 切换到下方分组时，记录角色卡在滚动区域内的位置。 */
/** @param {RoleScrollAnchor} anchor 本次折叠的滚动锚点。 @returns {() => void} 中止滚动补偿并清理监听。 */
function keepRoleInView({ button, list, nav, offset }) {
  const controller = new AbortController()
  const firstAction = document
    .getElementById(button.getAttribute('aria-controls'))
    ?.querySelector('.home-new-chat')
  // 浏览器可能选中正在收起的旧内容作为锚点，这次过渡由新角色卡来决定滚动位置。
  const previousAnchor = nav.style.overflowAnchor
  nav.style.overflowAnchor = 'none'

  function adjustScroll() {
    const header = button.getBoundingClientRect()
    const roomForAction = firstAction
      ? firstAction.getBoundingClientRect().bottom - header.top
      : header.height
    const target = Math.max(0, Math.min(offset, nav.clientHeight - roomForAction))
    const position = header.top - nav.getBoundingClientRect().top
    nav.scrollTop += position - target
  }
  const observer = new ResizeObserver(adjustScroll)
  function stop() {
    if (controller.signal.aborted) return
    controller.abort()
    observer.disconnect()
    nav.style.overflowAnchor = previousAnchor
  }

  adjustScroll()
  const transition = list
    .getAnimations()
    .find((animation) => animation.transitionProperty === 'grid-template-rows')
  if (transition) {
    observer.observe(list)
    void transition.finished.then(() => {
      if (!controller.signal.aborted) adjustScroll()
      stop()
    }, stop)
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
      nav.addEventListener(event, stop, { passive: true, signal: controller.signal })
  } else stop()
  return stop
}

function CharacterGroups({
  state,
  activeChatPhases,
  activeFormId,
  flow,
  client,
  expandedRoleId,
  onExpandChange,
  onDelete,
  onAffiliation
}) {
  const scrollAnchor = useRef(null)
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current
    scrollAnchor.current = null
    if (anchor) return keepRoleInView(anchor)
  }, [expandedRoleId])

  function toggleRole(roleId, button) {
    const nav = button.closest('.home-navigation')
    const list = nav?.querySelector('.home-role-disclosure[data-expanded="true"]')
    const closingAbove = list?.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    scrollAnchor.current = closingAbove
      ? {
          button,
          list,
          nav,
          offset: button.getBoundingClientRect().top - nav.getBoundingClientRect().top
        }
      : null
    onExpandChange((current) => {
      const resolved = current === undefined ? state.target.characterId : current
      return resolved === roleId ? null : roleId
    })
  }

  return state.characters.map((role) => (
    <CharacterGroup
      key={role.id}
      role={role}
      activeFormId={activeFormId}
      state={state}
      activeChatPhases={activeChatPhases}
      flow={flow}
      client={client}
      expanded={expandedRoleId === role.id}
      onToggle={toggleRole}
      onDelete={onDelete}
      onAffiliation={onAffiliation}
    />
  ))
}
function Subtitle({ state, subtitles, replayingTurn, onToggleReplay, theatre, chat }) {
  const replaying = state.replayingLine || replayingTurn
  if (!state.text && !replaying) return <div className="home-subtitle" />
  let replayLabel = '回放当句对话'
  if (replayingTurn) replayLabel = theatre ? '停止整场回放' : '停止本轮回放'
  else if (state.replayingLine) replayLabel = '停止当句回放'
  return (
    <section className="home-subtitle" aria-label="当前台词">
      <div className="subtitle-name">
        <span>{state.name}</span>
        {(state.canReplayLine || replaying) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="subtitle-replay"
            aria-label={replayLabel}
            onClick={onToggleReplay}
          >
            {replaying ? <Square /> : <Volume2 />}
          </Button>
        )}
      </div>
      <div className="subtitle-body">
        <div className="subtitle-text">
          <PlayingSubtitle text={state.text} progress={subtitles} chat={chat} />
        </div>
        {state.text && state.translation && (
          <div className="subtitle-translation">
            <SubtitleText text={state.translation} chat={chat} />
          </div>
        )}
        {state.lineReplayError && (
          <div className="subtitle-replay-error" role="alert">
            {state.lineReplayError}
          </div>
        )}
      </div>
    </section>
  )
}
function ModelPicker({ state, flow, onConfigure, fakeConnection = null }) {
  const hasRealModels = state.connections.some((item) => item.models.length)
  if (!hasRealModels && !fakeConnection) return null
  const activeFake = state.snapshot?.diagnosticConnection
  const selection = activeFake ?? selectedModel(state)
  const fakeModels =
    __ENABLE_FAKE_DIAGNOSTICS__ && fakeConnection
      ? [fakeConnection.modelId, fakeConnection.responsesModelId].filter(Boolean)
      : []
  function change(value) {
    if (!value) return
    const model = JSON.parse(value)
    const isFake =
      model.connectionId === fakeConnection?.connectionId && fakeModels.includes(model.modelId)
    void flow.chooseModel(model, isFake ? model : null)
  }
  const options = state.connections.flatMap((connection) =>
    connection.models.map((model) => ({
      value: JSON.stringify({ connectionId: connection.id, modelId: model.id }),
      label: model.id,
      group: connection.name
    }))
  )
  options.unshift(
    ...fakeModels.map((modelId) => ({
      value: JSON.stringify({ connectionId: fakeConnection.connectionId, modelId }),
      label: modelId,
      group: 'Fake 诊断服务（临时）'
    }))
  )
  const hasSelectedValue = Boolean(activeFake || (hasConnection(state) && selection))
  return (
    <div className="home-model-picker">
      <SelectField
        label="对话模型"
        options={options}
        placeholder="选择模型"
        value={hasSelectedValue && selection ? JSON.stringify(selection) : ''}
        onChange={change}
        footer={{ label: '管理模型', onAction: onConfigure }}
      />
    </div>
  )
}

function buildModelControl(state, flow, onConfigure, fakeConnection = null) {
  const hasAvailableModels =
    state.connections.some((item) => item.models.length > 0) || Boolean(fakeConnection)
  if (hasAvailableModels)
    return (
      <ModelPicker
        state={state}
        flow={flow}
        onConfigure={onConfigure}
        fakeConnection={fakeConnection}
      />
    )
  if (!hasConnection(state)) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="home-model-configure"
        onClick={onConfigure}
      >
        前往配置模型
      </Button>
    )
  }
  return null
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

const replyPhaseLabels = {
  generation: '正在生成回复…',
  speech: '正在合成语音…',
  presentation: '正在播放回复…'
}

function Composer({
  identityControl,
  onRecordingChange,
  state,
  flow,
  asrReady,
  onVoiceInstall,
  onConfigure,
  onSend,
  replyVoice,
  commandOptions,
  diagnosticOptions,
  scenarioProgress,
  compact,
  onFocus,
  diagnosticsControl = null,
  fakeScenarioControl = null,
  savingFakeScenario = false,
  fakeConnection = null
}) {
  const textarea = useRef(null)
  const composer = useRef(null)
  const configured = hasConnection(state) || Boolean(state.snapshot?.diagnosticConnection)
  const readonly =
    state.target.tab === 'scripted-dialogue' ||
    Boolean(state.snapshot?.participantIssue) ||
    !state.target.characterId
  const active = Boolean(state.snapshot?.activeTurnId)
  const files = flow.input().attachments
  const conflict = flow.reasoningState().conflict
  const canSend =
    configured &&
    !readonly &&
    !state.sending &&
    !savingFakeScenario &&
    !flow.input().savingReplyVoice &&
    !active &&
    !conflict &&
    (Boolean(state.draft.trim()) || files.items.length > 0) &&
    files.items.every((f) => f.state === 'ready') &&
    (!state.target.chatId || state.snapshot?.admission.canGenerate)
  const commands = useComposerCommands({
    state,
    flow,
    options: commandOptions,
    diagnosticOptions,
    input: textarea,
    available: !readonly && !compact
  })

  useEffect(() => {
    if (!textarea.current) return
    textarea.current.style.height = 'auto'
    textarea.current.style.height =
      Math.min(144, Math.max(28, textarea.current.scrollHeight)) + 'px'
  }, [state.draft, compact, textarea])
  function change(event) {
    flow.setDraft(event.target.value)
    commands.show()
  }
  function focus() {
    commands.show()
    onFocus?.()
  }
  function submit() {
    if (commands.mode) commands.submit()
    else if (canSend) void onSend()
  }
  function keydown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (commands.palette.handleKeyDown(event)) return
    if (event.key !== 'Enter' || event.shiftKey) return
    if (commands.mode && (event.altKey || event.ctrlKey || event.metaKey || event.repeat)) return
    event.preventDefault()
    submit()
  }
  function preserveCommandFocus(event) {
    if (commands.mode) event.preventDefault()
  }
  function confirmClear() {
    void commands.run(commands.intent)
  }
  function toggleReplyVoice() {
    void replyVoice.toggle().catch((error) => {
      if (flow.getSnapshot().target === state.target) flow.update({ problem: error.message })
    })
  }
  let placeholder = '和角色说点什么…'
  if (readonly) placeholder = '此对话仅供阅读'
  const snapshot = state.snapshot
  const saveFailed = snapshot?.persistence.state === 'failed'
  const latestTurnId = snapshot?.chat.turns.at(-1)?.id
  const execution = snapshot?.executions.find((item) => item.turnId === latestTurnId)
  const executionProblem = execution?.problem
  const turnProblem =
    !state.sending && executionProblem?.code !== 'cancelled' ? executionProblem?.message : null
  const problem =
    state.problem ??
    snapshot?.persistence.problem?.message ??
    snapshot?.problem?.message ??
    turnProblem
  const replyStatus = execution?.state === 'running' ? replyPhaseLabels[execution.phase] : null
  const status = state.sending ? '正在发送…' : replyStatus
  const modelControl = readonly ? null : buildModelControl(state, flow, onConfigure, fakeConnection)
  const canSelectCommand =
    !commands.intent &&
    !commands.pending &&
    (!commands.palette.open || (commands.palette.active && !commands.palette.active.disabledReason))
  const submitButton = active ? (
    <Button size="icon-sm" className="home-composer-send" aria-label="停止生成" onClick={flow.stop}>
      <Square size={16} />
    </Button>
  ) : (
    <Button
      size="icon-sm"
      className="home-composer-send"
      aria-label={commands.mode ? '执行命令' : '发送消息'}
      disabled={commands.mode ? !canSelectCommand : !canSend}
      onMouseDown={preserveCommandFocus}
      onClick={submit}
    >
      <ArrowUp />
    </Button>
  )
  return (
    <div className="home-composer-group" data-compact={compact || undefined}>
      {compact && active && (
        <button className="story-live-status" onClick={flow.stop} title="停止生成">
          {status ?? '正在回复…'} <Square size={12} /> 停止
        </button>
      )}
      {problem && (
        <div className="composer-problem" role="alert">
          {problem}
          {saveFailed && (
            <Button size="sm" variant="outline" onClick={flow.retrySave}>
              重试保存
            </Button>
          )}
        </div>
      )}
      {missingModel(state) && (
        <div className="composer-problem" role="status">
          原模型已不可用，请重新选择模型。
        </div>
      )}
      {state.recoveredDrafts?.map((item) => (
        <details key={item.id} className="chat-recovery">
          <summary>
            「{item.title}」{item.edit ? '原消息已移除 · 查看编辑草稿' : '已删除 · 查看未发送草稿'}
          </summary>
          <p>{item.text}</p>
          {item.files.length > 0 && <p>附件 {item.files.join('、')}</p>}
          <Button
            size="sm"
            disabled={readonly || state.sending}
            onClick={() => flow.restoreDraft(item.id)}
          >
            追加到当前输入框
          </Button>
          <Button size="sm" variant="ghost" onClick={() => flow.discardRecovery(item.id)}>
            丢弃草稿
          </Button>
        </details>
      ))}
      {flow.input().toolConflict && (
        <div className="composer-problem" role="alert">
          {flow.input().toolConflict.message}
          <Button size="sm" variant="ghost" onClick={() => flow.resolveToolConflict(false)}>
            取消
          </Button>
          <Button size="sm" onClick={() => flow.resolveToolConflict(true)}>
            确认联动
          </Button>
        </div>
      )}
      <ThinkingConflict flow={flow} />
      {!compact && scenarioProgress}
      {!compact && fakeScenarioControl}
      <AttachmentList draft={files} disabled={state.sending} />
      <div className="home-composer" ref={composer}>
        <textarea
          ref={textarea}
          onFocus={focus}
          onBlur={commands.dismiss}
          aria-label="消息"
          {...(commands.mode && commands.palette.inputProps)}
          data-chat-command-escape={commands.palette.open || undefined}
          placeholder={placeholder}
          value={state.draft}
          onChange={change}
          onKeyDown={keydown}
          disabled={readonly}
          rows={1}
        />
        <CommandPalette
          anchor={composer}
          label={commands.diagnosticMode ? '开发者命令' : '聊天命令'}
          palette={commands.palette}
        />
        <ClearChatConfirmation
          anchor={composer}
          intent={commands.intent}
          changed={commands.changed}
          pending={commands.pending}
          onConfirm={confirmClear}
          onCancel={commands.cancel}
          onDismiss={commands.dismissConfirmation}
        />
        <div className="home-composer-toolbar">
          <div className="home-composer-leading">
            <AddAttachments draft={files} disabled={readonly || state.sending} />
            <ToolMenu
              enabled={flow.enabledTools()}
              onChange={(names, intent) => flow.setTools(names, intent)}
              active={active}
              disabled={readonly || state.sending}
            />
            {!readonly && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="home-reply-voice"
                aria-label="语音合成"
                aria-pressed={replyVoice.enabled}
                aria-description={replyVoice.hint}
                title={replyVoice.disabledReason ?? replyVoice.hint ?? '语音合成'}
                disabled={Boolean(replyVoice.disabledReason)}
                onClick={toggleReplyVoice}
              >
                {replyVoice.enabled ? (
                  <Volume2 aria-hidden="true" />
                ) : (
                  <VolumeX aria-hidden="true" />
                )}
              </Button>
            )}
            {diagnosticsControl}
            {identityControl}
            {status && (
              <span className="composer-status" role="status">
                {status}
              </span>
            )}
          </div>
          <div className="home-composer-actions">
            {modelControl}
            {!readonly && <ThinkingPicker flow={flow} />}
            <VoiceInput
              onRecordingChange={onRecordingChange}
              client={flow.client}
              flow={flow}
              disabled={readonly}
              ready={asrReady}
              onInstall={onVoiceInstall}
            />
            {submitButton}
          </div>
        </div>
      </div>
    </div>
  )
}

/** @param {{client: import('../../backend/client.js').BackendClient, setup: object, setupState: object, startupPending: boolean, onStartupReady: () => void}} props 应用连接、后台任务和启动封面。 @returns {import('react').ReactElement} 正式主页，历史悬浮于稳定舞台之上。 */
export function HomePage({ client, setup, setupState, startupPending, onStartupReady }) {
  const [subtitles] = useState(() => new SubtitleProgress())
  const [flow] = useState(() => new HomeFlow(client))
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot)
  const applicationUpdate = useApplicationUpdate()
  const [story, setStory] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [auto, setAuto] = useState(true)
  const [writing, setWriting] = useState(false)
  const pendingStoryReply = useRef(null)
  /** @type {ReturnType<typeof useDialogNavigation<HomeDialogPage>>} */
  const { frames, open, push, replace, dismiss } = useDialogNavigation()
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
  const stageElement = useRef(null)
  const messageInput = useCallback(
    () => stageElement.current?.querySelector('.home-composer textarea'),
    []
  )
  const previousStageCenter = useRef(null)
  const stagePress = useRef(null)
  const [toolAnchor, setToolAnchor] = useState(null)
  const [historyTab, setHistoryTab] = useState('history')
  const reminderRecords = state.snapshot?.chat.meta.reminders
  const reminders = useMemo(() => pendingReminders(reminderRecords), [reminderRecords])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [expandedRoleId, setExpandedRoleId] = useState(undefined)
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
  const [galleryPreview, setGalleryPreview] = useState(null)
  const closeBackground = useCallback(() => {
    setBackgroundTarget(null)
    setPickerPreview(null)
  }, [])
  const closeWardrobe = useCallback(() => setWardrobeTarget(null), [])
  let currentBackground = state.draftBackground
  if (state.target.chatId)
    currentBackground = state.snapshot
      ? state.snapshot.chat.meta.settings.presentation.background
      : state.restoredStage?.background
  const backgroundKnown = state.target.chatId
    ? Boolean(state.snapshot || state.restoredStage)
    : !state.loading
  const [decodedBackground, setDecodedBackground] = useState(undefined)
  const backgroundId = currentBackground?.id ?? null
  const stageCovered = Boolean(deleting || voiceInstall || (story && historyOpen))
  const backgroundSuspended = Boolean(rootDialog || stageCovered)
  let stagePreview = null
  if (!stageCovered && activeDialog === 'outfits') stagePreview = galleryPreview
  else if (!backgroundSuspended && backgroundTarget === state.target) stagePreview = pickerPreview
  const [wardrobeActor, setWardrobeActor] = useState(null)
  const [stageEditor, setStageEditor] = useState(null)
  const [replaceTarget, setReplaceTarget] = useState(null)
  const isTheatre = state.target.tab === 'scripted-dialogue'
  const theatreChat = isTheatre && !state.snapshot?.participantIssue ? state.snapshot?.chat : null
  const editor = theatreChat && stageEditor?.target === state.target ? stageEditor : null
  const theatreRoles = (theatreChat?.characterIds ?? [])
    .map((id) => state.characters.find((item) => item.id === id))
    .filter(Boolean)
  const [stageState, setStageState] = useState({
    text: '',
    name: '',
    guideId: null,
    canReplayLine: false,
    replayingLine: false,
    lineReplayError: null,
    problem: null,
    loading: false,
    hasModel: false,
    modelsSettled: false,
    canRetryModel: false,
    shownOutfitKey: null,
    failedOutfitKey: null,
    sides: null
  })
  const theatreStage = isTheatre
    ? resolveTheatreStageState({
        actors: theatreRoles,
        sides: stageState.sides,
        orientation: theatreChat?.meta.settings.presentation.orientation,
        requestedPanel: editor?.panel ?? null
      })
    : null
  const canvas = useRef(null)
  const stage = useRef(null)
  const onRecordingChange = useCallback((active) => stage.current?.setRecording(active), [])
  const stageTarget =
    state.loading && !state.target.chatId && !state.target.characterId ? null : state.target
  const subtitleChat = state.snapshot?.chat.id === stageState.chatId ? state.snapshot?.chat : null
  const sequenceId = state.snapshot?.presentation.sequenceId ?? null
  const draftPresentation = state.draftOutfit?.model?.presentation
  const currentReplay = turnReplay?.chatId === state.target.chatId ? turnReplay : null
  const downloadsOpen = activeDialog === 'downloads'
  const downloads = useDownloadJobs(client, {
    outfits: downloadsOpen || frames.some(({ page }) => page.kind === 'outfits'),
    backgrounds: downloadsOpen || frames.some(({ page }) => page.kind === 'outfits'),
    resources: downloadsOpen
  })
  const downloadCount = downloads.count
  useEffect(() => {
    void flow.mount()
    return () => flow.dispose()
  }, [flow])
  useEffect(() => {
    void setup.refreshFeatures()
  }, [setup])
  useEffect(() => {
    if (startupPending || deleting || voiceInstall || rootDialog || (story && historyOpen)) return
    const platform = navigator.userAgentData?.platform ?? navigator.platform
    const isMac = platform.toLowerCase().startsWith('mac')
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
    const controller = new StageController(client, setStageState, subtitles)
    stage.current = controller
    controller.mount(canvas.current)
    const host = desktopHost()
    let active = true
    let visible = true
    function sync() {
      if (active) controller.setVisible(visible && !document.hidden)
    }
    const stop = host.onWindowVisibility((value) => {
      visible = value
      sync()
    })
    void host
      .getWindowVisibility()
      .then((value) => {
        visible = value
        sync()
      })
      .catch(() => {})
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      stop()
      document.removeEventListener('visibilitychange', sync)
      controller.dispose()
      stage.current = null
    }
  }, [client, subtitles])
  useEffect(() => {
    if (!stageTarget) return
    if (stage.current)
      stage.current.player.suppressScript = isTheatre && flow.liveTheatre !== stageTarget
    void stage.current?.select(
      stageTarget.characterId,
      stageTarget.chatId,
      sequenceId,
      draftPresentation,
      isTheatre,
      state.draftOutfit?.formId
    )
  }, [stageTarget, flow, sequenceId, draftPresentation, isTheatre, state.draftOutfit?.formId])
  const now = useRevealClock(state.snapshot?.chat.meta.lotteries)
  const activeInteraction = useActiveInteraction(state, now)
  const revealPending =
    state.snapshot?.chat.meta.lotteries?.some((item) => item.revealAt > now) ?? false
  const restoredSubtitle = state.restoredStage?.subtitle ?? null
  useEffect(() => {
    stage.current?.setHistory(state.snapshot, restoredSubtitle)
  }, [state.snapshot, restoredSubtitle, revealPending])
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
    if (panel) setHistoryOpen(false)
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
      setToolsOpen(false)
      closeWardrobe()
      stage.current?.setReadingLog(true)
    }
    setStageEditor(null)
    closeBackground()
    setHistoryOpen(true)
  }
  function hideHistory() {
    if (story) stage.current?.setReadingLog(false)
    setHistoryOpen(false)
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
  function sendMessage() {
    return flow.send((chatId) => {
      setScenarioPlan((plan) => {
        if (!plan || plan !== currentPlan) return plan
        return { ...plan, key: 'chat:' + chatId, sent: true }
      })
      stage.current?.stopReplay(chatId)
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
  function changeStageLayout(expanded) {
    const rect = stageElement.current.getBoundingClientRect()
    previousStageCenter.current = rect.left + rect.width / 2
    setStory(expanded)
  }

  function enterStory() {
    setWriting(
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
    if (!auto) stage.current?.stopReplay()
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
        stageElement.current?.querySelector('[aria-label="全窗口舞台"]')?.focus()
    })
  }

  function toggleRail() {
    setRailOpen(!railOpen)
    setToolsOpen(false)
    closeBackground()
    closeWardrobe()
    setStageEditor(null)
  }

  function toggleEditor() {
    setWriting(!editorVisible)
    if (!editorVisible) requestAnimationFrame(() => messageInput()?.focus())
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
    // 鼠标切换后让空格继续用于翻句；键盘操作工具栏时保留按钮焦点。
    if (event.detail) stageElement.current?.focus()
  }

  function advanceStory() {
    stage.current?.player.advanceReplay()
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
    stagePress.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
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

  function clickStoryStage(event) {
    const press = stagePress.current
    stagePress.current = null
    if (
      press &&
      event.button === 0 &&
      !event.defaultPrevented &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4 &&
      !event.target.closest(storyControls) &&
      !window.getSelection()?.toString()
    )
      advanceStory()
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
  function openDownload(target, title, formId) {
    push({ kind: 'resource', target, title, formId, layout: 'outfit-detail-dialog' })
  }
  function resourceDownloadStarted(id) {
    replace(id, downloadPage('resources'))
  }
  function showOutfits(target) {
    open({ kind: 'outfits', title: '舞台资源', layout: 'outfit-manager', target })
  }
  function openBackgroundPicker(fromCommand = false) {
    closeWardrobe()
    commandPickerTarget.current = fromCommand ? state.target : null
    if (story) setToolsOpen(true)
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
    if (story) setToolsOpen(true)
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
  function manageStoredCharacter(id) {
    push({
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
  const stageThemeStyle = characterStageThemeVars(activeThemeColor)
  const replayingTurn = Boolean(currentReplay && !currentReplay.error)
  const manualStage =
    story && replayingTurn && !auto && !historyOpen && !rootDialog && !voiceInstall && !deleting
  const replaying = replayingTurn || stageState.replayingLine
  const liveAuto = !replaying && Boolean(state.sending || state.snapshot?.activeTurnId)
  const stageLocked = story && replaying
  const editorVisible = writing || (!stageState.text && !state.snapshot?.activeTurnId)
  const storyWritable = Boolean(
    story && !isTheatre && state.target.characterId && !state.snapshot?.participantIssue
  )
  // 仅当输入框可在展开与收起间切换时显示底部光条；空白新对话没有台词可退回，不显示收起入口。
  const storyInputHandleVisible =
    storyWritable &&
    !activeInteraction.item &&
    (!editorVisible || Boolean(stageState.text || state.snapshot?.activeTurnId))
  const finishStoryReply = useEffectEvent((turnId) => {
    const finished = state.snapshot?.executions.some(
      (run) => run.turnId === turnId && run.state === 'finished'
    )
    if (!finished || replaying) return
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
  useLayoutEffect(() => {
    stage.current?.player.setStoryCaptions(story)
    const previous = previousStageCenter.current
    previousStageCenter.current = null
    if (previous === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const element = stageElement.current
    const rect = element.getBoundingClientRect()
    const offset = previous - (rect.left + rect.width / 2)
    // 画布一次调整到目标尺寸，仅在合成层平移角色，避免每帧重建 WebGL 缓冲。
    const timing = { duration: 220, easing: 'cubic-bezier(.2,.7,.25,1)' }
    const movement = canvas.current.animate(
      [{ translate: offset + 'px 0' }, { translate: '0 0' }],
      timing
    )
    const fade = element.animate([{ opacity: 0.78 }, { opacity: 1 }], timing)
    const sidebar = !story && element.parentElement.querySelector('.home-sidebar')
    const slide =
      sidebar &&
      sidebar.animate(
        [
          { opacity: 0.3, translate: '-12px 0' },
          { opacity: 1, translate: '0 0' }
        ],
        timing
      )
    return () => {
      movement.cancel()
      fade.cancel()
      if (slide) slide.cancel()
    }
  }, [story])
  useLayoutEffect(() => {
    stage.current?.player.setReplayAuto(!story || stageState.replayingLine || auto)
  }, [story, auto, stageState.replayingLine])

  useEffect(() => {
    if (!story) return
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
          (backgroundTarget === state.target || (wardrobe && wardrobeTarget === state.target))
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
    !historyOpen &&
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
        onChoose: chooseStageOutfit,
        onManage: openOutfits,
        onRetryModel: retryStageModel
      }
    : null
  const backgroundAvailable =
    !historyOpen &&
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
    hint: voiceEnabled && voiceFeature?.ready === false ? '语音资源尚未就绪。' : undefined,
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
  const theatreModelControl = theatreChat
    ? buildModelControl(state, flow, () => openSettings())
    : null
  const missing = state.chats.filter(
    (chat) => chat.mode === state.target.tab && chat.participantIssue
  )
  const theatre = state.chats.filter(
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
            initialId={page.initialId}
            initialTab={page.initialTab}
            initialPersonaId={page.initialPersonaId}
            personas={state.personas}
            personaProblem={state.personaProblem}
            onRefreshPersonas={flow.refreshPersonas}
            focusAffiliation={page.focusAffiliation}
            active={activeDialog === 'characters'}
            completedJob={setupState.job?.status === 'succeeded' ? setupState.job.id : null}
            packages={
              setupState.managedCatalog?.groups.find((group) => group.id === 'voices')?.options
            }
            onRefresh={refreshCharacters}
            onClose={onDismiss}
            onOutfits={editOutfits}
            onChat={(characterId) => {
              setExpandedRoleId(characterId)
              flow.newChat(characterId)
              onDismiss()
              if (rootDialog === 'persona-picker') dismiss(frames[0].id)
            }}
            onPackage={(item, formId) =>
              openDownload(
                item.id,
                item.updateAvailable ? '查看语音包更新' : '使用推荐语音包',
                formId
              )
            }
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
          />
        )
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
            onDownload={openDownload}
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
      case 'resource':
        return (
          <ResourceDownloadConfirmation
            title={page.title}
            target={page.target}
            formId={page.formId}
            client={client}
            setup={setup}
            onClose={onDismiss}
            onStarted={() => resourceDownloadStarted(id)}
          />
        )
      case 'outfit-detail':
        return page.render(onDismiss)
    }
  }
  return (
    <>
      <main
        className="home-page"
        data-story={story || undefined}
        aria-label="数字小祥主页"
        inert={startupPending}
      >
        <Tabs value={state.target.tab} onValueChange={flow.setTab} activationMode="manual" asChild>
          <aside className="home-sidebar">
            <div className="home-brand">
              <img src={logo} alt="" width="40" height="40" />
              <img src={wordmark} alt="数字小祥" width="132" height="38" />
            </div>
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
            <nav className="home-navigation" aria-label="角色与对话">
              {state.loading && (
                <p className="home-empty" role="status">
                  正在读取对话…
                </p>
              )}
              <TabPanel className="home-tab-panel" value="single-character">
                {!state.loading && (
                  <CharacterGroups
                    state={state}
                    activeChatPhases={activeChatPhases}
                    activeFormId={isTheatre ? null : activeForm}
                    flow={flow}
                    client={client}
                    expandedRoleId={activeExpandedRoleId}
                    onExpandChange={setExpandedRoleId}
                    onDelete={setDeleting}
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
                      roles={state.characters}
                      client={client}
                    />
                  ))}
                </section>
              )}
            </nav>
            <div className="home-sidebar-footer">
              <NoticeStack
                notices={state.notices}
                onDismiss={flow.dismiss}
                onSettings={openSettings}
              />
              <div className="home-sidebar-actions">
                <Button
                  variant="ghost"
                  className="home-settings"
                  aria-haspopup="dialog"
                  onClick={() => openCharacters()}
                >
                  <Users size={16} />
                  角色管理
                </Button>
                <div className="home-sidebar-action-row">
                  <Button
                    variant="ghost"
                    className="home-settings"
                    aria-haspopup="dialog"
                    onClick={() => openSettings()}
                  >
                    <Settings size={16} />
                    设置
                  </Button>
                  <UpdateButton
                    update={applicationUpdate.update}
                    onClick={() => openSettings('application', 'update')}
                  />
                  {downloadCount > 0 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="home-downloads"
                      aria-label="下载中心"
                      title={'下载中心（' + downloadCount + ' 个待处理任务）'}
                      aria-haspopup="dialog"
                      aria-description={downloadCount + ' 个待处理任务'}
                      onClick={showDownloads}
                    >
                      <Download size={16} />
                      <span className="home-download-count" aria-hidden="true">
                        {downloadCount}
                      </span>
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </aside>
        </Tabs>
        <section
          className="home-stage"
          onPointerDownCapture={manualStage ? startStagePress : undefined}
          onPointerMoveCapture={manualStage ? trackStagePress : undefined}
          onPointerCancelCapture={() => {
            stagePress.current = null
          }}
          onClick={manualStage ? clickStoryStage : undefined}
          aria-label="角色舞台"
          ref={stageElement}
          tabIndex={-1}
          style={story ? undefined : stageThemeStyle}
          data-has-role-theme={!story && stageThemeStyle ? 'true' : undefined}
        >
          <StageBackdrop
            story={story}
            client={client}
            asset={backgroundKnown ? (currentBackground ?? null) : undefined}
            onStartupReady={startupPending ? setDecodedBackground : undefined}
          />
          {stagePreview !== null && (
            <StageBackgroundPreview
              key={frames.at(-1)?.id ?? 'picker'}
              story={story}
              client={client}
              candidate={stagePreview}
            />
          )}
          <div
            className="home-canvas"
            ref={canvas}
            data-stage-state={stageState.loading ? 'loading' : 'ready'}
          />
          <div className={stageState.text ? 'stage-scrim active' : 'stage-scrim'} />
          {stageState.loading && !stageState.hasModel && (
            <div className="home-stage-status" role="status">
              正在加载…
            </div>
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
          {setupState.connectionProblem && (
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
              <Button onClick={() => setupTheatre(null)}>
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
              key={state.target.chatId}
              reminders={reminders}
              chatId={state.target.chatId}
              client={client}
              expanded={railOpen}
              onExpand={toggleRail}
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
                theatreChat && !state.snapshot?.activeTurnId
                  ? () => setupTheatre(theatreChat)
                  : null
              }
            />
          )}
          {(!story || toolsOpen) && (
            <StageToolbar
              key={story ? 'story' : 'normal'}
              story={story}
              initialAnchor={story ? null : toolAnchor}
              onPlace={setToolAnchor}
              locked={stageLocked}
              onExpand={enterStory}
              onRestorePickerFocus={restorePickerFocus}
              target={state.target}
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
                onApply: flow.chooseBackground,
                onManage: () => showBackgrounds()
              }}
              theatre={stageTools}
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
                manual={replayingTurn && !auto}
                advance={advanceStory}
              />
            ) : (
              <Subtitle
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
                story={story}
                snapshot={state.snapshot}
                sending={state.sending}
                problem={state.problem ?? currentReplay?.error}
                confirming={replaceTarget?.target === state.target}
                canReplay={Boolean(replayTurnId)}
                replaying={Boolean(currentReplay && !currentReplay.error)}
                canGenerate={
                  hasConnection(state) &&
                  state.snapshot.admission.canGenerate &&
                  !flow.reasoningState().conflict
                }
                modelControl={
                  <>
                    {theatreModelControl}
                    <ThinkingPicker flow={flow} />
                  </>
                }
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
                  onRecordingChange={onRecordingChange}
                  compact={story && !editorVisible}
                  onFocus={story ? () => setWriting(true) : undefined}
                  identityControl={
                    <IdentityButton state={state} flow={flow} onOpen={openIdentity} />
                  }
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
          {storyInputHandleVisible && (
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
              snapshot={state.snapshot}
              characters={state.characters}
              now={now}
              onClose={hideHistory}
              play={playHistoryAudio}
              onReplayTurn={replayFromStoryLog}
            />
          )}
          {!story &&
            (historyOpen ? (
              <HistoryPanel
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
            ) : (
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
                <Button
                  className="history-handle"
                  variant="ghost"
                  aria-label="展开聊天记录"
                  onClick={showHistory}
                >
                  <ChevronLeft />
                </Button>
              </>
            ))}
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
