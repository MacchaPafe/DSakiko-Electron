import { useEffect, useRef, useState } from 'react'

/**
 * 聊天记录和剧情记录共用单句试听。静音时先展示操作入口，避免打断正在进行的整轮回放。
 * @param {Function} play 舞台的单句试听入口。
 * @param {{muted: boolean, toggle: () => void}} sound 本地舞台声音。
 * @returns {object} 当前行状态、切换和清理操作。
 */
export function useHistoryPreview(play, sound) {
  const request = useRef(null)
  const [playback, setPlayback] = useState(null)
  useEffect(() => () => request.current?.abort(), [])
  // 用户也可以在舞台工具栏解除静音，原句上的提示应随之消失。
  if (playback?.blocked && !sound.muted) setPlayback(null)

  function stop() {
    request.current?.abort()
    request.current = null
    setPlayback(null)
  }

  function start(id, audio) {
    stop()
    const active = new AbortController()
    request.current = active
    setPlayback({ id, playing: true })
    play(audio, active.signal, (error) => {
      if (active.signal.aborted || request.current !== active) return
      request.current = null
      setPlayback(error ? { id, error } : null)
    })
  }

  function toggle(id, audio) {
    if (playback?.id === id && playback.playing) return stop()
    if (!sound.muted) return start(id, audio)
    stop()
    setPlayback({ id, blocked: true })
  }

  function unmuteAndPlay(id, audio) {
    if (sound.muted) sound.toggle()
    start(id, audio)
  }
  return { playback, toggle, stop, unmuteAndPlay }
}
