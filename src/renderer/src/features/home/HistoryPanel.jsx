import { SpeechSignalView } from './SpeechSignal.jsx'
import { useHistoryPreview } from './use-history-preview.js'
import { MutedPreviewNotice } from './MutedPreviewNotice.jsx'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  Check,
  ChevronRight,
  GitBranch,
  Play,
  Sparkles,
  Square,
  UserRound,
  Volume2
} from 'lucide-react'
import { CharacterAvatar } from './CharacterAvatar.jsx'
import { Button } from '../../components/ui/button.jsx'

import { Tabs, TabList, Tab, TabPanel } from '../../components/ui/segmented-tabs.jsx'
import { ReminderList } from './Reminders.jsx'
import { HistoryList } from './HistoryList.jsx'
import { HistoryTurn } from './HistoryTurn.jsx'
import { formatFirstStepSummary, formatRunIssues } from '../diagnostics/format-usage.js'
import { dialogueKey, historyGroups } from './history.js'
import { fitHistorySize, HISTORY_SIZE_KEY, readHistorySize } from './history-size.js'
import { optionalPlatform } from '../../host/platform.js'

import { MessageText, WebLink } from './DialogueMarkdown.jsx'
import { webHref } from '../../../../shared/dialogue-markdown.js'

function toolStatus(tool) {
  return (
    {
      succeeded: '已完成',
      failed: '失败',
      interrupted: '已中断',
      accepted: '等待结果',
      disabled: '已禁用'
    }[tool.outcome?.status] ?? '调用中'
  )
}
function Sources({ items }) {
  const sources = new Map()
  for (const source of items ?? []) {
    const href = webHref(source.url)
    if (href) sources.set(href, source.title || new URL(href).hostname)
  }
  return (
    <ul className="web-sources">
      {[...sources].map(([url, title]) => (
        <li key={url}>
          <WebLink href={url}>{title}</WebLink>
        </li>
      ))}
    </ul>
  )
}

function FileDownloads({ client, files }) {
  const [error, setError] = useState('')
  const local = optionalPlatform()?.computer?.offline && optionalPlatform().offline
  async function download(file) {
    let access
    try {
      setError('')
      access = await client.assets.access(file.asset)
      const response = await fetch(access.url)
      if (!response.ok) throw new Error('无法读取文件。')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) {
      setError(failure.message)
    } finally {
      if (access) void client.assets.releaseAccess(access.leaseId).catch(() => {})
    }
  }
  if (local)
    return (
      <div className="history-files">
        {files.map((file) => {
          const image = local.getSnapshot().index.images.find((item) => item.id === file.asset.id)
          if (!image || !file.mediaType?.startsWith('image/'))
            return <small key={file.asset.id}>{file.name} · 未下载</small>
          return (
            <img
              key={file.asset.id}
              alt={file.name}
              src={local.localUrl(image.file)}
              loading="lazy"
              style={{ maxWidth: '100%', maxHeight: 240 }}
            />
          )
        })}
      </div>
    )
  return (
    <div className="history-files">
      {files.map((file) => (
        <button
          type="button"
          key={file.asset.id + file.name}
          title={'下载 ' + file.name}
          onClick={() => download(file)}
        >
          {file.name}
        </button>
      ))}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
function ToolDetails({ tool }) {
  const value = tool.display ?? tool.outcome?.value ?? tool.outcome?.problem ?? tool.outcome
  const result = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <section className="history-tool-detail">
      <strong>{tool.toolName}</strong>
      <span>{toolStatus(tool)}</span>
      <div>参数</div>
      <pre>{JSON.stringify(tool.arguments, null, 2)}</pre>
      <div>结果</div>
      <pre>{result ?? '等待工具返回结果'}</pre>
      {tool.sources?.length > 0 && <Sources items={tool.sources} />}
    </section>
  )
}
function ReasoningDetails({ text, chat }) {
  const [expanded, setExpanded] = useState(false)
  function toggle(event) {
    setExpanded(event.currentTarget.open)
  }
  return (
    <details className="history-tools" onToggle={toggle}>
      <summary>模型思考了</summary>
      {expanded && (
        <div className="history-reasoning">
          <MessageText text={text} chat={chat} />
        </div>
      )}
    </details>
  )
}

/**
 * 聊天记录中的抽签结果小卡片，展示主题、中签项及原有备选签条。
 * @param {{lottery: import('./history.js').LotteryHistorySummary}} props 结构化抽签结果。
 * @returns {import('react').ReactElement} 紧凑的抽签结果卡片。
 */
function LotteryResultCard({ lottery }) {
  return (
    <div className="history-lottery-card" aria-label={`抽签结果：${lottery.title}`}>
      <div className="history-lottery-header">
        <span className="history-lottery-badge">
          <Sparkles size={12} aria-hidden="true" />
          <span>抽签结果</span>
        </span>
      </div>
      <div className="history-lottery-title">{lottery.title}</div>
      <div className="history-lottery-winner">
        <Check size={13} aria-hidden="true" />
        <span>抽中：{lottery.winner}</span>
      </div>
      {lottery.options.length > 0 && (
        <div className="history-lottery-options">
          {lottery.options.map((option, index) => {
            const isWinner =
              lottery.winnerIndex !== null
                ? index === lottery.winnerIndex
                : option === lottery.winner
            return (
              <span
                key={index}
                className="history-lottery-chip"
                data-winner={isWinner || undefined}
              >
                {option}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

function HistoryMessage({
  client,
  chat,
  theatre,
  row,
  actions,
  editor,
  preview,
  turnReplay,
  liveSignal,
  muted,
  onReplayTurn
}) {
  if (row.kind === 'reasoning') return <ReasoningDetails text={row.text} chat={chat} />
  if (row.kind === 'sources')
    return (
      <details className="history-tools">
        <summary>引用来源</summary>
        <Sources items={row.sources} />
      </details>
    )
  if (row.kind === 'tools') {
    const pending = row.tools.some((tool) => !tool.outcome || tool.outcome.status === 'accepted')
    const failed = row.tools.some((tool) =>
      ['failed', 'interrupted'].includes(tool.outcome?.status)
    )
    let status = ''
    if (pending) status = ' · 进行中'
    else if (failed) status = ' · 有未完成项'
    return (
      <details className="history-tools">
        <summary>调用了工具{status}</summary>
        {row.tools.map((tool) => (
          <ToolDetails key={tool.id} tool={tool} />
        ))}
      </details>
    )
  }
  const audio = row.kind === 'assistant' ? row.audio : null
  const linePlayback = preview.playback?.id === row.id ? preview.playback : null
  const turnPlayback = turnReplay?.id === row.replayTurnId ? turnReplay : null
  const playing = linePlayback?.playing
  const replaying = turnPlayback && !turnPlayback.error
  const playbackLabel = playing ? '停止语音' : '播放语音'
  let replayLabel = theatre ? '回放整场' : '回放本轮回复'
  if (replaying) replayLabel = '停止回放'
  function toggleAudio() {
    preview.toggle(row.id, audio)
  }
  function toggleTurn() {
    onReplayTurn(row.replayTurnId)
  }
  return (
    <article
      className={'history-message history-' + row.kind}
      data-row-id={row.id}
      data-line-key={dialogueKey(chat?.id, row.line)}
    >
      <div className="history-message-header">
        {row.persona &&
          (row.persona.avatar ? (
            <CharacterAvatar role={row.persona} client={client} size={20} />
          ) : (
            <UserRound size={16} aria-hidden="true" />
          ))}
        <span className="history-speaker">{row.name}</span>
        {liveSignal && (
          <span className="history-signal">
            <SpeechSignalView signal={liveSignal} muted={muted} />
          </span>
        )}
        {audio && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="history-play-audio"
            aria-label={playbackLabel}
            title={playbackLabel}
            onClick={toggleAudio}
          >
            {playing ? <Square /> : <Volume2 />}
          </Button>
        )}
        {row.missingAudio && <small>语音未下载</small>}
        {!optionalPlatform()?.computer?.offline && actions}
      </div>
      <div
        className={theatre ? 'history-message-body history-theatre-line' : 'history-message-body'}
      >
        {!editor && row.replayTurnId && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="history-play-audio"
            aria-label={replayLabel}
            title={replayLabel}
            onClick={toggleTurn}
          >
            {replaying ? <Square /> : <Play />}
          </Button>
        )}
        {editor ??
          (row.kind === 'system' && row.lottery ? (
            <LotteryResultCard lottery={row.lottery} />
          ) : (
            <div className="history-bubble">
              <MessageText text={row.text} chat={chat} />
              {row.attachments && <FileDownloads client={client} files={row.attachments} />}
              {row.kind === 'assistant' && row.translation && (
                <div className="history-translation">
                  <MessageText text={row.translation} chat={chat} />
                </div>
              )}
            </div>
          ))}
      </div>
      {linePlayback?.blocked && (
        <MutedPreviewNotice onPlay={() => preview.unmuteAndPlay(row.id, audio)} />
      )}
      {(linePlayback?.error || turnPlayback?.error) && (
        <p className="home-inline-problem" role="status">
          {turnPlayback?.error ?? '这句语音无法播放'}
        </p>
      )}
    </article>
  )
}

function readingStorage() {
  const host = optionalPlatform()
  return host?.drafts ?? (host?.windowControls && host.session)
}

function savedReading(reading, chatId) {
  if (!reading || !chatId) return null
  if (reading.current?.chatId === chatId) return reading.current
  try {
    const saved = JSON.parse(readingStorage()?.getItem('reading.' + chatId) ?? 'null')
    return saved?.chatId === chatId ? saved : null
  } catch {
    return null
  }
}

// 记录首条可见消息及其行内偏移。旋转、重排或重开面板时，按消息身份恢复。
function readingAnchor(list) {
  const rows = list.querySelectorAll('[data-row-id]')
  const top = list.getBoundingClientRect().top
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const row = rows[low]
  if (row) return { id: row.dataset.rowId, offset: row.getBoundingClientRect().top - top }
}

function restoreAnchor(list, saved) {
  const row = saved.id && list.querySelector('[data-row-id="' + CSS.escape(saved.id) + '"]')
  if (row)
    list.scrollTop +=
      row.getBoundingClientRect().top - list.getBoundingClientRect().top - saved.offset
  else list.scrollTop = saved.top
}

/**
 * @param {{reading?:import('react').RefObject<{chatId:string,top:number}|null>, sound: {muted: boolean, toggle: () => void}, showModelThinking: boolean, snapshot: object|null, characters: object[], onClose: () => void, onPlayAudio: (audio: import('./history.js').AudioMaterial, signal: AbortSignal, onStop: (error?: Error) => void) => void, onPlayTurn: (turnId: string) => void, turnReplay: {id: string, error: string|null}|null}} props 对话观察、单句试听与由舞台管理的整轮回放。
 * @returns {import('react').ReactElement} 独立滚动的悬浮历史，离开底部时不抢占阅读位置。
 */
export function HistoryPanel({
  mobile = false,
  closing,
  reading,
  playingKey,
  signal,
  sound,
  tab,
  setTab,
  reminders,
  showModelThinking,
  now,
  client,
  snapshot,
  characters,
  onClose,
  onBranch,
  onConflict,
  trackEdit,
  returnFromBranch,
  onPlayAudio,
  onPlayTurn,
  turnReplay,
  diagnostics = null
}) {
  const panel = useRef(null)
  const scroll = useRef(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)
  const [unread, setUnread] = useState(false)
  const [preferred, setPreferred] = useState(readHistorySize)
  const [available, setAvailable] = useState({ width: 360, height: 671 })
  const preview = useHistoryPreview(onPlayAudio, sound)
  const stopPreview = useEffectEvent(preview.stop)
  useEffect(() => {
    if (closing) stopPreview()
  }, [closing])
  const drag = useRef(null)
  const currentSize = useRef(preferred)
  const size = fitHistorySize(preferred, available)
  function replayTurn(turnId) {
    preview.stop()
    onPlayTurn(turnId)
  }
  useLayoutEffect(() => {
    if (mobile) return
    const element = panel.current
    const stage = element.parentElement
    const bottom = stage.querySelector('.home-bottom')
    function measure() {
      const style = getComputedStyle(element)
      const controls = bottom.querySelector('.home-subtitle')?.nextElementSibling
      const editorTop = bottom.offsetTop + (controls?.offsetTop ?? bottom.offsetHeight)
      // 记录拉到最宽时，仍给剧情、舞台工具和侧栏恢复入口留下操作空间。
      const controlsWidth = stage.querySelector('.sidebar-restore') ? 232 : 176
      const width = stage.clientWidth - parseFloat(style.right) - controlsWidth
      const height = editorTop - parseFloat(style.top) - 16
      setAvailable((old) =>
        old.width === width && old.height === height ? old : { width, height }
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    observer.observe(bottom)
    measure()
    return () => observer.disconnect()
  }, [mobile])
  const groups = useMemo(
    () => historyGroups(snapshot, now, showModelThinking, characters),
    [snapshot, now, showModelThinking, characters]
  )
  const warnings = snapshot?.chat.meta.extensions?.pythonImport?.normalizationWarnings ?? []
  // 语音和回放按钮可以在轮次结束后出现，记录内容没有变化时不提示新消息。
  const contentKey = useMemo(
    () =>
      JSON.stringify(
        groups
          .flatMap((group) => group.rows)
          .map((row) => ({
            ...row,
            replayTurnId: null,
            ...(row.kind === 'assistant' ? { audio: null } : {})
          }))
      ),
    [groups]
  )
  const chatId = snapshot?.chat.id
  const PendingText = optionalPlatform()?.offline?.PendingText
  const lastContent = useRef(contentKey)
  const localHash = useRef(null)
  const historyHash = snapshot?.history?.hash
  const local = !!snapshot?.local
  const lastChat = useRef(chatId)
  useEffect(() => {
    // 首次恢复本机阅读位置时，加载历史快照本身不代表有新消息。
    if (
      lastContent.current !== contentKey &&
      !(localHash.current && localHash.current === historyHash) &&
      !following.current &&
      (lastChat.current === chatId || !readingStorage())
    )
      setUnread(true)
    lastChat.current = chatId
    localHash.current = local ? historyHash : null
    lastContent.current = contentKey
  }, [contentKey, chatId, local, historyHash])
  function initialRow() {
    return savedReading(reading, chatId)?.id
  }
  useLayoutEffect(() => {
    if (tab !== 'history' || !scroll.current) return
    const saved = savedReading(reading, chatId)
    if (reading) reading.current = saved
    following.current = !(saved && saved.chatId === chatId)
    if (!following.current) {
      if (mobile || saved.id) restoreAnchor(scroll.current, saved)
      else scroll.current.scrollTop = saved.top
    }
  }, [reading, chatId, tab, mobile])
  useLayoutEffect(() => {
    if (tab !== 'history' || !scroll.current) return
    if (following.current) scroll.current.scrollTop = scroll.current.scrollHeight
    else if (
      mobile &&
      optionalPlatform()?.offline &&
      reading?.current?.chatId === chatId &&
      reading.current
    )
      restoreAnchor(scroll.current, reading.current)
  }, [contentKey, tab, mobile, reading, chatId])
  useLayoutEffect(() => {
    if (tab !== 'history') return
    const list = scroll.current
    const observer = new ResizeObserver(() => {
      if (following.current) list.scrollTop = list.scrollHeight
      else if (reading?.current?.chatId === chatId && (mobile || reading.current.id))
        restoreAnchor(list, reading.current)
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [tab, mobile, reading, chatId])
  function saveSize(value) {
    currentSize.current = value
    setPreferred(value)
  }
  function beginResize(event) {
    if (event.button !== 0) return
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      ...size,
      axis: event.currentTarget.dataset.axis
    }
    currentSize.current = size
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  function resize(event) {
    const origin = drag.current
    if (!origin) return
    let width = origin.width
    let height = origin.height
    if (origin.axis !== 'height') width += origin.x - event.clientX
    if (origin.axis !== 'width') height += event.clientY - origin.y
    applyResize(width, height, origin.axis)
  }
  function applyResize(width, height, axis) {
    const fitted = fitHistorySize(
      { width: Math.max(280, width), height: Math.max(220, height) },
      available
    )
    // 只拖动宽度时，不能把小窗口限制下的实际高度写回用户的高度偏好。
    saveSize({
      width: axis === 'height' ? preferred.width : fitted.width,
      height: axis === 'width' ? preferred.height : fitted.height
    })
  }
  function rememberSize() {
    try {
      optionalPlatform()?.preferences.device.setItem(
        HISTORY_SIZE_KEY,
        JSON.stringify(currentSize.current)
      )
    } catch {
      /* 本地存储不可用时仍允许调整。 */
    }
  }
  function finishResize() {
    if (!drag.current) return
    drag.current = null
    rememberSize()
  }
  function resizeWithKeyboard(event) {
    const axis = event.currentTarget.dataset.axis
    let { width, height } = size
    if (axis !== 'height' && event.key === 'ArrowLeft') width += 20
    else if (axis !== 'height' && event.key === 'ArrowRight') width -= 20
    else if (axis !== 'width' && event.key === 'ArrowDown') height += 20
    else if (axis !== 'width' && event.key === 'ArrowUp') height -= 20
    else return
    event.preventDefault()
    const changedAxis = ['ArrowLeft', 'ArrowRight'].includes(event.key) ? 'width' : 'height'
    applyResize(width, height, changedAxis)
    rememberSize()
  }
  function saveReading() {
    const storage = readingStorage()
    if (!storage || !reading || !chatId) return
    try {
      if (reading.current) storage.setItem('reading.' + chatId, JSON.stringify(reading.current))
      else storage.removeItem('reading.' + chatId)
    } catch {
      /* 存储不可用时仍保留本次滚动位置。 */
    }
  }
  function handleScroll() {
    if (tab !== 'history') return
    const element = scroll.current
    following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 36
    if (mobile) setAway(!following.current)
    if (reading)
      reading.current = following.current
        ? null
        : {
            chatId,
            top: element.scrollTop,
            ...((mobile || groups.length > 16) && readingAnchor(element))
          }
    saveReading()
    if (following.current) setUnread(false)
  }
  function latest() {
    if (reading) reading.current = null
    saveReading()
    following.current = true
    setAway(false)
    scroll.current.scrollTop = scroll.current.scrollHeight
    setUnread(false)
  }
  function renderTurn({ turn, rows }, index) {
    const matchedRun = diagnostics?.runs?.findLast((item) => item.turnId === turn.id)
    const usage = diagnostics?.showSummary ? formatFirstStepSummary(matchedRun) : ''
    const summaryText = [formatRunIssues(matchedRun), usage].filter(Boolean).join(' · ')
    return (
      <HistoryTurn
        key={turn.id}
        client={client}
        snapshot={snapshot}
        offline={!!snapshot?.local || !!optionalPlatform()?.computer?.offline}
        turn={turn}
        remaining={groups.length - index - 1}
        rows={rows}
        onBranch={onBranch}
        onConflict={onConflict}
        trackEdit={trackEdit}
        now={now}
        diagnosticSummary={summaryText}
        onInspectDiagnostics={diagnostics?.onInspect ?? null}
        renderRow={(row, actions, editor) => (
          <HistoryMessage
            client={client}
            chat={snapshot?.chat}
            theatre={theatre}
            row={row}
            muted={sound.muted}
            liveSignal={
              playingKey && dialogueKey(snapshot?.chat.id, row.line) === playingKey ? signal : null
            }
            actions={actions}
            editor={editor}
            preview={preview}
            turnReplay={turnReplay}
            onReplayTurn={replayTurn}
          />
        )}
      />
    )
  }
  const theatre = snapshot?.chat.mode === 'scripted-dialogue'
  const historyTitle = theatre ? '小剧场记录' : '聊天记录'
  const hasReminders = reminders.length > 0
  const activeTab = hasReminders ? tab : 'history'

  // 当最后一条待触发提醒被删除或触发后，自动切回聊天记录，避免停留在已隐藏的提醒页签。
  useEffect(() => {
    if (!hasReminders && tab === 'reminders') setTab('history')
  }, [hasReminders, tab, setTab])

  return (
    <Tabs asChild value={activeTab} onValueChange={setTab}>
      <aside
        className="history-panel"
        aria-label={activeTab === 'history' ? historyTitle : '本对话的提醒'}
        ref={panel}
        inert={closing}
        style={mobile ? undefined : size}
      >
        <header data-has-tabs={hasReminders ? 'true' : undefined}>
          {hasReminders ? (
            <TabList aria-label="对话侧栏" className="history-panel-tabs">
              <Tab value="history">{historyTitle}</Tab>
              <Tab value="reminders">
                <span>提醒</span>
                <span className="history-tab-count">{reminders.length}</span>
              </Tab>
            </TabList>
          ) : (
            <h2 className="history-panel-title">{historyTitle}</h2>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="history-panel-close"
            aria-label={activeTab === 'history' ? '收起聊天记录' : '收起提醒'}
            onClick={onClose}
          >
            <ChevronRight />
          </Button>
        </header>
        {activeTab === 'history' && returnFromBranch && (
          <div className="history-branch-notice" role="status">
            <span className="history-branch-notice-label">
              <GitBranch size={13} aria-hidden="true" />
              已创建分支
            </span>
            <Button
              size="xs"
              variant="ghost"
              className="history-branch-return"
              onClick={returnFromBranch}
            >
              返回原对话
            </Button>
          </div>
        )}
        <TabPanel
          forceMount
          value="history"
          className="history-scroll"
          ref={scroll}
          onScroll={handleScroll}
        >
          {!snapshot && <p className="home-empty">开始一段新的对话吧。</p>}
          {snapshot?.participantIssue && (
            <p className="home-inline-problem">
              {snapshot.participantIssue.code === 'ambiguous-theater-characters'
                ? '无法区分原小剧场的两位角色。你仍可阅读台词、播放已有语音。'
                : '缺少对话角色。你仍可阅读记录、播放已有语音。'}
            </p>
          )}
          {warnings.some((warning) => warning.code === 'legacy_chat_model_unavailable') && (
            <p className="home-inline-problem">原对话的部分模型文件已缺失，当前使用默认模型。</p>
          )}
          {warnings.some((warning) => warning.code === 'legacy_tool_order_unresolved') && (
            <p className="home-inline-problem">部分旧工具调用的位置无法确认，已保留其原有顺序。</p>
          )}
          {snapshot?.chat.meta.workspaceFiles?.length > 0 && (
            <details className="history-tools">
              <summary>会话文件</summary>
              <FileDownloads client={client} files={snapshot.chat.meta.workspaceFiles} />
            </details>
          )}
          {local && snapshot.truncated && (
            <p className="home-empty">已显示本机保存的记录，连接电脑后可查看更多。</p>
          )}
          <HistoryList items={groups} initialRow={initialRow} onMeasured={handleScroll}>
            {renderTurn}
          </HistoryList>
          {PendingText && <PendingText chatId={chatId} />}
          {snapshot?.problem && <p className="home-inline-problem">{snapshot.problem.message}</p>}
        </TabPanel>
        {hasReminders && (
          <TabPanel value="reminders" className="reminder-pane">
            <ReminderList items={reminders} chatId={snapshot?.chat.id} client={client} />
          </TabPanel>
        )}
        {activeTab === 'history' && (unread || (mobile && away)) && (
          <Button className="history-latest" size="sm" onClick={latest}>
            <ArrowDown />
            {unread ? '新消息' : '回到最新'}
          </Button>
        )}
        {['width', 'height', 'both'].map((axis) => (
          <button
            key={axis}
            className={'history-resize history-resize-' + axis}
            data-axis={axis}
            aria-label={
              { width: '调整记录框宽度', height: '调整记录框高度', both: '调整记录框大小' }[axis]
            }
            onPointerDown={beginResize}
            onPointerMove={resize}
            onPointerUp={finishResize}
            onLostPointerCapture={finishResize}
            onKeyDown={resizeWithKeyboard}
          />
        ))}
      </aside>
    </Tabs>
  )
}
