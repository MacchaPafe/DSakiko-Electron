import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { platformHost } from '../../host/platform.js'
import { initialStageState, StageController, SubtitleProgress } from './stage-controller.js'

/**
 * 普通布局与剧情模式共用一个舞台。仅业务目标变化时重新选择演出，尺寸由画布自己观察。
 * @param {object} options 业务连接、对话状态与本机播放策略。
 * @returns {object} 稳定的挂载点、展示快照和本机控制入口。
 */
export function useHomeStage({
  client,
  flow,
  state,
  isTheatre,
  revealPending,
  story,
  mobile,
  auto
}) {
  const [stageState, setStageState] = useState(initialStageState)
  const [subtitles] = useState(() => new SubtitleProgress())
  const canvas = useRef(null)
  const stage = useRef(null)
  const onRecordingChange = useCallback((active) => stage.current?.setRecording(active), [])
  const stageTarget =
    state.loading && !state.target.chatId && !state.target.characterId ? null : state.target
  const sequenceId = state.snapshot?.presentation.sequenceId ?? null
  const draftPresentation = state.draftOutfit?.model?.presentation
  useEffect(() => {
    const controller = new StageController(client, setStageState, subtitles)
    stage.current = controller
    controller.mount(canvas.current)
    const stop = platformHost().lifecycle.subscribe(({ visible }) => controller.setVisible(visible))
    return () => {
      stop()
      controller.dispose()
      stage.current = null
    }
  }, [client, subtitles])
  useEffect(() => {
    if (!stageTarget) return
    if (stage.current)
      stage.current.player.suppressScript = isTheatre && flow.liveTheatre !== stageTarget
    // 离线阅读时切换为真实订阅，只更新实时锚点，不重置正在回放的句子。
    const current = stage.current
    if (
      platformHost().offline &&
      stageTarget.chatId &&
      current?.chatId === stageTarget.chatId &&
      current.player.mode === 'replay' &&
      sequenceId &&
      current.player.sequenceId !== sequenceId
    ) {
      current.player.follow(sequenceId, true)
      return
    }
    void stage.current?.select(
      stageTarget.characterId,
      stageTarget.chatId,
      sequenceId,
      draftPresentation,
      isTheatre,
      state.draftOutfit?.formId
    )
  }, [stageTarget, flow, sequenceId, draftPresentation, isTheatre, state.draftOutfit?.formId])
  const restoredSubtitle = state.restoredStage?.subtitle ?? null
  useEffect(() => {
    stage.current?.setHistory(state.snapshot, restoredSubtitle)
  }, [state.snapshot, restoredSubtitle, revealPending])
  useLayoutEffect(() => {
    stage.current?.player.setStoryCaptions(story)
  }, [story])
  useLayoutEffect(() => {
    stage.current?.player.setReplayAuto(!story || stageState.replayingLine || auto)
  }, [story, auto, stageState.replayingLine])

  useEffect(() => {
    stage.current?.player.readStory(mobile && story, state.snapshot)
  }, [mobile, story, state.snapshot, sequenceId])
  useEffect(() => {
    if (story) return platformHost().enterStoryDisplay?.()
  }, [story])

  function toggleMute() {
    const player = stage.current?.player
    if (player) player.setPlaybackOptions({ muted: !player.getPlaybackOptions().muted })
  }
  const sound = { muted: stageState.muted, toggle: toggleMute }
  return { stage, canvas, stageState, subtitles, onRecordingChange, sound }
}
