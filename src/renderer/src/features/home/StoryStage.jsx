import { useHistoryPreview } from './use-history-preview.js'
import { MutedPreviewNotice } from './MutedPreviewNotice.jsx'
import { StageMuteButton } from './StageMuteButton.jsx'
import { useModalDialog } from '../../components/ui/use-modal-dialog.js'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'
import {
  BookOpenText,
  ChevronDown,
  EyeOff,
  Pencil,
  Drama,
  LockKeyhole,
  Menu,
  Minimize,
  Play,
  Settings2,
  Square,
  X
} from 'lucide-react'
import { ReminderBell, ReminderList } from './Reminders.jsx'
import { HistoryList } from './HistoryList.jsx'
import { storyHistoryRows } from './history.js'
import { MessageText, PlayingSubtitle, SubtitleText } from './DialogueMarkdown.jsx'
import './story-stage.css'

function Glyph({ kind }) {
  const paths = {
    auto: (
      <>
        <path
          d="M4.4 9a8.3 8.3 0 1 1 .4 7.2M2.5 4.9l1.2 5.4 5-1.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        <path d="m10 8 6 4-6 4z" fill="currentColor" />
      </>
    ),
    replay: (
      <>
        <path
          d="M18.5 6A8 8 0 1 0 20 14M19 2v5h-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
        />
        <path d="m10 8 6 4-6 4z" fill="currentColor" />
      </>
    ),
    voice: (
      <>
        <path d="M2 9h3v7H2zm5-.8L14 4v16l-7-4.1Z" fill="currentColor" />
        <path
          d="m17 7 3-2m-2 7h4m-5 5 3 2"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </>
    )
  }
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      {paths[kind]}
    </svg>
  )
}

/** @param {object} props 剧情舞台的播放状态与现有舞台操作。 @returns {import('react').ReactElement} 右侧收放工具栏。 */
export function StoryRail({
  mobile,
  sound,
  reminders,
  chatId,
  client,
  expanded,
  stageSlot,
  picking,
  onExpand,
  onHide,
  onExit,
  onLog,
  toolsOpen,
  onTools,
  auto,
  canToggleAuto,
  onAuto,
  canReplay,
  replaying,
  onReplay,
  onSetup
}) {
  const popupId = useId()
  const stripId = useId()
  const toggleLabel = expanded ? '收起工具栏' : '展开工具栏'
  let replayLabel = '回放'
  if (replaying) replayLabel = '停止'
  return (
    <nav
      className="story-rail"
      aria-label="剧情舞台工具栏"
      hidden={picking}
      data-open={expanded || undefined}
    >
      <button
        className="story-rail-toggle"
        onClick={onExpand}
        aria-controls={stripId}
        aria-expanded={expanded}
        aria-label={toggleLabel}
        title={toggleLabel}
      >
        {expanded ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
      </button>
      {mobile && !expanded && <StageMuteButton story sound={sound} />}
      <div className="story-strip" id={stripId} hidden={!expanded}>
        <button onClick={onReplay} disabled={!canReplay && !replaying}>
          {replaying ? <Square /> : <Glyph kind="replay" />}
          <span>{replayLabel}</span>
        </button>
        <button
          onClick={canToggleAuto ? onAuto : undefined}
          aria-disabled={!canToggleAuto}
          aria-pressed={auto}
          className="story-auto"
          title={canToggleAuto ? '自动推进台词' : '新回复自动播放，结束后恢复回放设置'}
        >
          <Glyph kind="auto" />
          {!canToggleAuto && <LockKeyhole className="story-lock" />}
          <span>自动</span>
        </button>
        <StageMuteButton story sound={sound} />
        {mobile && <div className="story-looks" ref={stageSlot} />}
        {!mobile && (
          <button onClick={onTools} aria-expanded={toolsOpen}>
            <Settings2 />
            <span>舞台</span>
          </button>
        )}
        {onSetup && (
          <button onClick={onSetup}>
            <Drama />
            <span>剧场设定</span>
          </button>
        )}
        {reminders.length > 0 && (
          <button popoverTarget={popupId} aria-label={`查看提醒（${reminders.length}）`}>
            <ReminderBell count={reminders.length} />
            <span>提醒</span>
          </button>
        )}
        <button onClick={onLog} aria-label="剧情记录">
          <BookOpenText />
          <span>记录</span>
        </button>
        {onHide && (
          <button onClick={onHide} aria-label="隐藏界面">
            <EyeOff />
            <span>隐藏</span>
          </button>
        )}
        <button onClick={onExit} title="退出剧情模式 (Esc)">
          <Minimize />
          <span>退出</span>
        </button>
      </div>
      <section
        id={popupId}
        className="story-reminders"
        popover="auto"
        role="dialog"
        aria-label="本对话的提醒"
      >
        <header>
          <strong>本对话的提醒</strong>
          <button popoverTarget={popupId} popoverTargetAction="hide" aria-label="关闭提醒">
            <X size={18} />
          </button>
        </header>
        <ReminderList items={reminders} chatId={chatId} client={client} />
      </section>
    </nav>
  )
}

/** @param {object} props 当前一句字幕与句内翻页操作。 @returns {import('react').ReactElement} 剧情字幕。 */
export function StoryCaption({
  state,
  chat,
  subtitles,
  manual,
  advance,
  mobile,
  mobileReply,
  writing,
  draft
}) {
  if (writing && mobileReply) {
    return (
      <div className="story-summary">
        <div>
          <strong>{state.name}</strong>
          <SubtitleText text={state.translation || state.text || ''} chat={chat} />
        </div>
        <button type="button" aria-label="收起输入框" onClick={mobileReply}>
          <ChevronDown size={20} />
        </button>
      </div>
    )
  }
  const reply = mobileReply && (
    <button
      type="button"
      className="story-reply"
      data-draft={draft || undefined}
      onClick={mobileReply}
    >
      <Pencil size={14} aria-hidden="true" />
      回复
    </button>
  )
  const words = (
    <>
      <div className="story-words" key={state.guideId ?? state.text}>
        <PlayingSubtitle text={state.text} progress={subtitles} chat={chat} />
      </div>
      {state.translation && (
        <div className="story-translation">
          <SubtitleText text={state.translation} chat={chat} />
        </div>
      )}
    </>
  )
  return (
    <div className="story-caption">
      {!state.text && reply}
      {state.text && (
        <section aria-label="当前台词" className="story-line">
          <div className="story-speaker">
            {state.name}
            {reply}
          </div>
          {mobile ? (
            <div className="mobile-story-body" key={state.guideId ?? state.lineKey ?? state.text}>
              {words}
            </div>
          ) : (
            words
          )}
          {manual && state.waiting && (
            <button className="story-next" aria-label="下一句" onClick={advance}>
              ▸
            </button>
          )}
        </section>
      )}
    </div>
  )
}

/** @param {object} props 正式存档、角色目录与独立语音试听。 @returns {import('react').ReactElement} 覆盖舞台的只读剧情记录。 */
export function StoryLog({ sound, snapshot, characters, now, onClose, play, onReplayTurn }) {
  const dialog = useModalDialog(onClose)
  const list = useRef(null)
  const preview = useHistoryPreview(play, sound)
  const { playback } = preview
  const playing = playback?.playing ? playback.id : null
  const rows = useMemo(
    () => storyHistoryRows(snapshot, now, characters),
    [snapshot, now, characters]
  )
  useLayoutEffect(() => {
    list.current.scrollTop = list.current.scrollHeight
  }, [])
  function renderEntry(row) {
    return (
      <article key={row.id} className="story-entry" data-kind={row.kind}>
        <div className="story-speaker">{row.name}</div>
        <MessageText text={row.text} chat={snapshot?.chat} />
        {row.attachments?.map((file) => (
          <small key={file.id ?? file.name}>{file.name ?? file.filename}</small>
        ))}
        {row.translation && (
          <div className="story-translation">
            <MessageText text={row.translation} chat={snapshot?.chat} />
          </div>
        )}
        {row.kind === 'user' && row.replayTurnId && (
          <button
            className="story-entry-action"
            aria-label="回放本轮回复"
            title="回放本轮回复"
            onClick={() => onReplayTurn(row.replayTurnId)}
          >
            <Play size={18} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        {row.audio && (
          <button
            className="story-entry-action"
            aria-label={playing === row.id ? '停止试听' : '重播语音'}
            onClick={() => preview.toggle(row.id, row.audio)}
          >
            {playing === row.id ? <Square /> : <Glyph kind="voice" />}
          </button>
        )}
        {playback?.id === row.id && playback.blocked && (
          <MutedPreviewNotice onPlay={() => preview.unmuteAndPlay(row.id, row.audio)} />
        )}
        {playback?.id === row.id && playback.error && <p role="alert">{playback.error.message}</p>}
      </article>
    )
  }
  return (
    <dialog {...dialog} className="story-log" aria-label="剧情记录">
      <button className="story-log-close" aria-label="关闭剧情记录" onClick={onClose} autoFocus>
        <X />
      </button>
      <div className="story-log-list" ref={list} tabIndex={0}>
        {rows.length === 0 && <p className="story-log-empty">暂无台词</p>}
        <HistoryList items={rows} story>
          {renderEntry}
        </HistoryList>
      </div>
    </dialog>
  )
}
