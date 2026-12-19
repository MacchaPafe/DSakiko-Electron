import { useRef, useState, useLayoutEffect } from 'react'

function useTabHistory() {
  const [historyTab, setHistoryTab] = useState('history')
  const [historyOpen, setHistoryOpen] = useState(false)
  const reading = useRef(null)
  return { historyTab, setHistoryTab, historyOpen, setHistoryOpen, reading }
}

/** @param {string} tab 当前工作区。 @returns {object} 窗口布局与两个页签各自的阅读位置。 */
export function useHomeLayout(tab) {
  const [story, setStory] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [writing, setWriting] = useState(false)
  const conversation = useTabHistory()
  const theatre = useTabHistory()
  const [expandedRoleId, setExpandedRoleId] = useState(undefined)
  const stageElement = useRef(null)
  const previousStageCenterRef = useRef(null)
  const navigation = useRef(null)
  const scroll = useRef(new Map())
  function rememberScroll(event) {
    scroll.current.set(tab, event.currentTarget.scrollTop)
  }
  useLayoutEffect(() => {
    if (navigation.current) navigation.current.scrollTop = scroll.current.get(tab) ?? 0
  }, [tab])
  function changeStageLayout(expanded) {
    const rect = stageElement.current.getBoundingClientRect()
    previousStageCenterRef.current = rect.left + rect.width / 2
    setStory(expanded)
  }

  return {
    story,
    railOpen,
    setRailOpen,
    toolsOpen,
    setToolsOpen,
    writing,
    setWriting,
    ...(tab === 'scripted-dialogue' ? theatre : conversation),
    navigation,
    rememberScroll,
    expandedRoleId,
    setExpandedRoleId,
    stageElement,
    changeStageLayout,
    previousStageCenterRef
  }
}

/** @param {boolean} story 剧情模式。 @param {object} canvas 常驻画布。 @param {object} stageElement 舞台。 @param {object} previousStageCenterRef 切换前的位置。 @returns {void} */
export function useStageTransition(story, canvas, stageElement, previousStageCenterRef) {
  useLayoutEffect(() => {
    const previous = previousStageCenterRef.current
    previousStageCenterRef.current = null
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
  }, [story, canvas, stageElement, previousStageCenterRef])
}
