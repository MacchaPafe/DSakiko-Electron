import { MobileInputTools, MobileModels } from './MobileInputTools.jsx'
import { useThinkingOptions } from './use-thinking-options.js'
import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { ArrowUp, AudioLines, Square, Plus, X } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { CommandPalette } from '../../components/ui/CommandPalette.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { platformHost } from '../../host/platform.js'
import { hasConnection, missingModel, selectedModel } from './home-flow.js'
import { ToolMenu, ThinkingPicker, ThinkingConflict } from './ToolControls.jsx'
import { AttachmentList, AddAttachments } from './AttachmentList.jsx'
import { ClearChatConfirmation } from './ClearChatConfirmation.jsx'
import { useComposerCommands } from './use-composer-commands.js'
import { VoiceInput } from './VoiceInput.jsx'
import { modelOptions } from './model-labels.js'
/* global __ENABLE_FAKE_DIAGNOSTICS__ */
function ModelPicker({ mobilePanel, state, flow, onConfigure, onReturn, fakeConnection = null }) {
  const thinking = useThinkingOptions(flow)
  const hasRealModels = state.connections.some((item) => item.models.length)
  if (!hasRealModels && !fakeConnection && !thinking) return null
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
    return flow.chooseModel(model, isFake ? model : null)
  }
  const connections = [...state.connections]
  if (fakeModels.length)
    connections.unshift({
      id: fakeConnection.connectionId,
      name: 'Fake 诊断服务（临时）',
      temporary: true,
      models: fakeModels.map((id) => ({ id }))
    })
  const options = modelOptions(connections)
  // 内置连接始终由后端选择。允许调节强度，不把占位文案作为模型 ID 提交。
  if (!options.length && thinking)
    options.push({ value: '', label: '内置模型', display: '内置模型', disabled: true })
  const current = options.find(
    (item) => item.value === (selection ? JSON.stringify(selection) : '')
  )
  const details = [current?.group, current?.label, thinking?.label].filter(Boolean).join(' · ')
  function display(option) {
    if (!thinking || thinking.choice === 'default') return option.display
    return option.display + ' · ' + thinking.label
  }

  if (mobilePanel)
    return (
      <MobileModels
        {...mobilePanel}
        options={options}
        current={current}
        display={display}
        thinking={thinking}
        change={change}
        onConfigure={onConfigure}
        disabled={Boolean(flow.input().savingModel || state.sending)}
      />
    )
  return (
    <div className="home-model-picker">
      <SelectField
        label="对话模型"
        options={options}
        placeholder="选择模型"
        value={current?.value ?? ''}
        onChange={change}
        disabled={Boolean(flow.input().savingModel || state.sending)}
        formatSelected={display}
        footer={{
          label: '管理模型',
          onAction: onConfigure,
          onReturn,
          description: details,
          controls: <ThinkingPicker thinking={thinking} />
        }}
      />
      {thinking?.notice && (
        <span role="status" className="model-reset-note">
          此前的强度已不可用，已恢复默认。
        </span>
      )}
    </div>
  )
}

/** @param {object} props 连接和选择回调。 @returns {import('react').ReactElement|null} 共用的模型选择入口。 */
export function ModelControl({
  mobilePanel,
  state,
  flow,
  onConfigure,
  onReturn,
  fakeConnection = null
}) {
  const hasAvailableModels =
    state.connections.some((item) => item.models.length > 0) || Boolean(fakeConnection)
  if (hasAvailableModels || hasConnection(state))
    return (
      <ModelPicker
        mobilePanel={mobilePanel}
        state={state}
        flow={flow}
        onConfigure={onConfigure}
        onReturn={onReturn}
        fakeConnection={fakeConnection}
      />
    )
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="home-model-configure"
      onClick={() => {
        mobilePanel?.close()
        onConfigure()
      }}
    >
      前往配置模型
    </Button>
  )
}

const replyPhaseLabels = {
  generation: '正在生成回复…',
  speech: '正在合成语音…',
  presentation: '正在播放回复…'
}

/** @param {object} props 会话、编辑器与发送回调。 @returns {import('react').ReactElement} 日常和剧情共用的输入区。 */
export function Composer({
  mobile = false,
  keepKeyboard = false,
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
  story,
  onFocus,
  diagnosticsControl = null,
  offline = false,
  offlineHint,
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
  const active = !offline && Boolean(state.snapshot?.activeTurnId)
  const input = flow.input()
  const files = input.attachments
  const [editing, setEditing] = useState(null)
  const [recording, setRecording] = useState(false)
  const conflict = flow.reasoningState().conflict
  const canSend = offline
    ? !readonly && !!state.draft.trim() && !state.sending
    : configured &&
      !readonly &&
      !state.sending &&
      !savingFakeScenario &&
      !input.savingModel &&
      !input.savingReplyVoice &&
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
    available: !offline && !readonly && !compact
  })

  const [toolsFor, setToolsFor] = useState(null)
  const tools = mobile && !compact && toolsFor === input
  function closeTools() {
    setToolsFor(null)
  }
  async function changeTools(names, intent) {
    const current = flow.input()
    await flow.setTools(names, intent)
    if (current.toolConflict || flow.reasoningState().conflict) closeTools()
  }
  function toggleMobileTools() {
    if (!tools) textarea.current?.blur()
    setToolsFor(tools ? null : input)
  }
  function recordFromTools() {
    closeTools()
    composer.current?.querySelector('.home-voice-input button')?.click()
  }
  const expanded = mobile
    ? tools
    : story ||
      editing === input ||
      recording ||
      Boolean(
        state.draft ||
        files.items.length ||
        commands.intent ||
        commands.pending ||
        commands.palette.open
      )
  useEffect(() => {
    if (story || !expanded) return
    function dismiss(event) {
      if (
        !event.target.closest('.home-canvas,.home-subtitle') ||
        document.querySelector(':popover-open,dialog[open]')
      )
        return
      if (!recording && !input.text && !files.items.length && !commands.intent && !commands.pending)
        setEditing(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [story, expanded, recording, input, files, commands.intent, commands.pending])
  function restoreFocus() {
    if (mobile) setToolsFor(null)
    textarea.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!textarea.current) return
    textarea.current.style.height = 'auto'
    textarea.current.style.height =
      Math.min(144, Math.max(28, textarea.current.scrollHeight)) + 'px'
  }, [state.draft, compact, expanded, textarea])
  function change(event) {
    setEditing(input)
    flow.setDraft(event.target.value)
    commands.show()
  }
  function focus() {
    if (mobile) setToolsFor(null)
    setEditing(input)
    commands.show()
    onFocus?.()
  }
  function submit() {
    if (commands.mode) commands.submit()
    else if (canSend)
      void onSend(() => {
        if (!input.text && !input.attachments.items.length) {
          setEditing((current) => (current === input ? null : current))
          if (mobile && flow.input() === input) {
            setToolsFor(null)
            if (!keepKeyboard) textarea.current?.blur()
          }
        }
      })
  }
  function keydown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (commands.palette.handleKeyDown(event)) return
    if (event.key !== 'Enter' || event.shiftKey || (mobile && !commands.mode)) return
    if (commands.mode && (event.altKey || event.ctrlKey || event.metaKey || event.repeat)) return
    event.preventDefault()
    submit()
  }
  function preserveCommandFocus(event) {
    if (commands.mode || mobile) event.preventDefault()
  }
  function confirmClear() {
    void commands.run(commands.intent)
  }
  function toggleReplyVoice() {
    if (mobile) restoreFocus()
    void replyVoice.toggle().catch((error) => {
      if (flow.getSnapshot().target === state.target) flow.update({ problem: error.message })
    })
  }
  let placeholder = '和角色说点什么…'
  if (offline && !state.snapshot?.history?.hash) placeholder = '仅保存草稿'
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
  let status = state.sending ? '正在发送…' : replyStatus
  if (input.savingModel) status = '正在切换模型…'
  const renderModel = (mobilePanel) =>
    readonly ? null : (
      <ModelControl
        mobilePanel={mobilePanel}
        state={state}
        flow={flow}
        onConfigure={onConfigure}
        fakeConnection={fakeConnection}
        onReturn={restoreFocus}
      />
    )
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
      {offline && offlineHint && (
        <div role="status" className="composer-problem">
          {offlineHint}{' '}
        </div>
      )}
      {!offline && missingModel(state) && (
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
      <div
        className="home-composer"
        data-input-open={tools || undefined}
        data-resting={!expanded || undefined}
        ref={composer}
      >
        {mobile && !offline && (
          <Button
            variant="ghost"
            size="icon"
            className="mobile-plus"
            aria-label="输入工具"
            aria-expanded={tools}
            onMouseDown={preserveCommandFocus}
            onClick={toggleMobileTools}
          >
            {tools ? <X /> : <Plus />}
          </Button>
        )}
        {!expanded && status && (
          <span className="sr-only" role="status">
            {status}
          </span>
        )}
        <textarea
          ref={textarea}
          onFocus={focus}
          onClick={focus}
          onBlur={commands.dismiss}
          aria-label="消息"
          {...(commands.mode && commands.palette.inputProps)}
          data-chat-command-escape={commands.palette.open || undefined}
          placeholder={!expanded && status ? status : placeholder}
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
          {!offline && tools && (
            <MobileInputTools
              close={closeTools}
              model={renderModel}
              identity={identityControl?.(closeTools)}
              diagnostics={diagnosticsControl}
              files={files}
              disabled={readonly || state.sending}
              record={platformHost().media ? recordFromTools : null}
              replyVoice={replyVoice}
              toggleReplyVoice={toggleReplyVoice}
              enabled={flow.enabledTools()}
              onChange={changeTools}
              active={active}
              problem={state.problem}
            />
          )}
          {!offline && !mobile && (
            <div className="home-composer-leading">
              <AddAttachments
                draft={files}
                disabled={readonly || state.sending}
                onAdded={mobile ? restoreFocus : undefined}
              />
              <ToolMenu
                enabled={flow.enabledTools()}
                onChange={changeTools}
                active={active}
                disabled={readonly || state.sending}
              />
              {diagnosticsControl}
              {identityControl?.()}
              {status && (
                <span className="composer-status" role="status">
                  {status}
                </span>
              )}
            </div>
          )}
          <div className="home-composer-actions">
            {!offline && !mobile && renderModel(null)}
            {!offline && !mobile && !readonly && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="home-reply-voice"
                aria-label="语音合成"
                aria-pressed={replyVoice.enabled}
                aria-description={replyVoice.hint}
                title={replyVoice.disabledReason ?? replyVoice.hint}
                disabled={Boolean(replyVoice.disabledReason)}
                onClick={toggleReplyVoice}
              >
                <AudioLines aria-hidden="true" />
                <span>语音</span>
              </Button>
            )}

            {!offline && platformHost().media && (
              <VoiceInput
                onBusyChange={setRecording}
                onRecordingChange={onRecordingChange}
                client={flow.client}
                flow={flow}
                disabled={readonly}
                ready={asrReady}
                onInstall={onVoiceInstall}
              />
            )}
            {submitButton}
          </div>
        </div>
      </div>
    </div>
  )
}
