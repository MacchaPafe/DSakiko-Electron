import { useState } from 'react'
import { MutedPreviewNotice } from './MutedPreviewNotice.jsx'
import { deriveCharacterTheme } from '../../styles/character-theme.js'
import { SpeechSignalView } from './SpeechSignal.jsx'
import { Square, Volume2 } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { PlayingSubtitle, SubtitleText } from './DialogueMarkdown.jsx'
/** @param {object} props 当前演出与回放状态。 @returns {import('react').ReactElement|null} 常驻舞台的普通台词覆盖层。 */
export function Subtitle({
  docked,
  pending,
  speakerColor,
  state,
  subtitles,
  replayingTurn,
  onToggleReplay,
  onUnmute,
  theatre,
  chat
}) {
  const color = deriveCharacterTheme(speakerColor)?.speaker
  const replaying = state.replayingLine || replayingTurn
  const [blocked, setBlocked] = useState(null)
  const needsSound = onUnmute && state.muted && state.canReplayLine && !replaying && !docked
  const line = state.lineKey ?? state.lineId ?? state.text
  if (blocked && (!needsSound || blocked.line !== line)) setBlocked(null)
  function toggle() {
    if (needsSound) setBlocked(blocked ? null : { line })
    else onToggleReplay()
  }
  function playWithSound() {
    setBlocked(null)
    onUnmute()
    onToggleReplay()
  }
  if (!state.text && !replaying) return <div className="home-subtitle" />
  let replayLabel = '回放当句对话'
  if (replayingTurn) replayLabel = theatre ? '停止整场回放' : '停止本轮回放'
  else if (state.replayingLine) replayLabel = '停止当句回放'
  return (
    <section
      className="home-subtitle"
      style={color ? { '--speaker': color, '--subtitle-accent': color } : undefined}
      aria-label="当前台词"
      data-line-key={state.lineKey}
      inert={docked && !replaying}
      data-replaying={replaying || undefined}
    >
      <div className="subtitle-name">
        <span>{state.name}</span>
        {(state.canReplayLine || replaying) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="subtitle-replay"
            aria-label={replayLabel}
            onClick={toggle}
          >
            {replaying ? <Square /> : <Volume2 />}
          </Button>
        )}
        <span className="subtitle-signal">
          <SpeechSignalView
            signal={subtitles.signal}
            muted={state.muted}
            recording={state.recording}
            pending={pending}
          />
          <i />
        </span>
      </div>
      {blocked && needsSound && <MutedPreviewNotice onPlay={playWithSound} />}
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
