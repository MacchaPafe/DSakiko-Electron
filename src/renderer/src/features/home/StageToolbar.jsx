import { platformHost } from '../../host/platform.js'
import { createPortal } from 'react-dom'
import { StageMuteButton } from './StageMuteButton.jsx'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { BackgroundPicker } from './BackgroundGallery.jsx'
import {
  EyeOff,
  Image as Picture,
  GripHorizontal,
  SlidersHorizontal,
  Move,
  X,
  Clapperboard,
  RotateCcw,
  Shirt,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { StageWardrobe } from './StageWardrobe.jsx'
import {
  placeToolbar,
  placeWardrobe,
  placeFromToggle,
  placeStoryButton,
  relativeAnchor
} from './stage-toolbar-layout.js'

function FacingIcon({ inward }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {inward ? (
        <>
          <path d="M2 20v-2q0-2 3-3l1-1v-1a5 5 0 0 1-3-5 4 4 0 0 1 8 0l1 2h-2v2q0 1-2 1" />
          <path d="M22 20v-2q0-2-3-3l-1-1v-1a5 5 0 0 0 3-5 4 4 0 0 0-8 0l-1 2h2v2q0 1 2 1" />
        </>
      ) : (
        <>
          <circle cx="6.5" cy="8" r="3.5" />
          <circle cx="17.5" cy="8" r="3.5" />
          <path d="M1.5 20v-1a5 5 0 0 1 10 0v1m1 0v-1a5 5 0 0 1 10 0v1" />
        </>
      )}
    </svg>
  )
}

function relativeRect(element, origin) {
  const rect = element.getBoundingClientRect()
  return {
    left: rect.left - origin.left,
    top: rect.top - origin.top,
    width: rect.width,
    height: rect.height
  }
}

function measureToolbar(bar, grip) {
  const rect = bar.getBoundingClientRect()
  const handle = relativeRect(grip, rect)
  return {
    width: rect.width,
    height: rect.height,
    gripX: handle.left + handle.width / 2,
    gripY: handle.top + handle.height / 2
  }
}

/**
 * 舞台工具栏与剧场舞台调整／换装浮窗。
 * @param {object} props 组件属性。
 * @param {{characterId: string|null, chatId: string|null, tab: string}} props.target 当前激活的对话目标。
 * @param {boolean} [props.adjusted] 当前移动舞台存在自定义构图。
 * @param {boolean} [props.story] 是否使用剧情舞台的固定工具位置。
 * @param {boolean} [props.locked] 回放期间锁定换装和背景。
 * @param {() => void} [props.onExpand] 进入剧情模式。
 * @param {boolean} [props.historyVisible] 聊天记录占用舞台右侧，包括退场动画。
 * @param {(keyboardApply?: boolean) => boolean} [props.onRestorePickerFocus] 尝试恢复输入框焦点，键盘应用背景时可直接恢复。
 * @param {object} [props.initialAnchor] 普通舞台记住的开关中心与方向。
 * @param {object|null} props.wardrobe 换装浮窗配置，不可用时为 null。
 * @param {(factor: number) => void} props.onZoom 舞台角色缩放回调。
 * @param {() => void} props.onReset 舞台视角或选中演员位置重置回调。
 * @param {{actors: Array<{id: string, displayName: string}>, panel: 'position'|'orientation'|null, selected: number|null|undefined, setPanel: (panel: 'position'|'orientation'|null) => void, face: (orientation: 'screen'|'face-to-face') => void, canFace: boolean, inward: boolean, degradedNote: string}|null} props.theatre 小剧场舞台调整配置。
 * @returns {import('react').ReactElement} 拖动中按舞台空间调整朝向的工具栏。
 */
export function StageToolbar({
  sound,
  target,
  wardrobe,
  background,
  localPicker,
  onZoom,
  onReset,
  theatre,
  story = false,
  storySlot,
  locked = false,
  onExpand,
  onRestorePickerFocus,
  mobile = false,
  pickerDismiss,
  adjusted = false,
  onHide,
  initialAnchor,
  historyVisible,
  expanded,
  setExpanded,
  onPlace
}) {
  const backgroundTrigger = useRef(null)
  const adjust = useRef(null)
  const toolbar = useRef(null)
  const storyButton = useRef(null)
  const [initialStory] = useState(() => {
    try {
      const point = JSON.parse(platformHost().preferences.device.getItem('storyAnchor'))
      if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) return point
    } catch {
      // 本地偏好不可读时沿用自动避让。
    }
    return null
  })
  const storyAnchor = useRef(initialStory)
  const grip = useRef(null)
  const trigger = useRef(null)
  const panel = useRef(null)
  const anchor = useRef(initialAnchor ?? null)
  const drag = useRef(null)
  const suppressClick = useRef(false)
  const layout = useRef(null)
  const id = useId()
  const backgroundOpen = background.open
  const closeBackground = background.close
  const closeWardrobe = wardrobe?.close
  const suspended = background.suspended
  const open = Boolean(!backgroundOpen && wardrobe?.open)

  const pinned = Boolean(story || open || backgroundOpen || theatre?.panel)
  const folded = !pinned && !expanded
  const disclosure = useRef(null)
  const motion = useRef(null)
  const interruptedClip = useRef(null)
  const previousFold = useRef(folded)
  // 收起时保留展开尺寸，裁剪动画结束后再移除其余按钮的布局。
  const [compact, setCompact] = useState(folded)
  if (!folded && compact) setCompact(false)
  function toggleTools(event) {
    if (event.detail && suppressClick.current) return
    if (open) closeWardrobe()
    if (backgroundOpen) closeBackground()
    if (theatre?.panel) theatre.setPanel(null)
    setExpanded(folded)
  }
  function escapeTools(event) {
    if (
      event.key !== 'Escape' ||
      folded ||
      pinned ||
      event.defaultPrevented ||
      event.target.closest('[popover]')
    )
      return
    event.preventDefault()
    event.stopPropagation()
    setExpanded(false)
    disclosure.current?.focus()
  }

  useLayoutEffect(() => {
    const bar = toolbar.current
    if (mobile) {
      // 宽屏切回手机时移除由桌面拖动定位写入的样式。
      bar.removeAttribute('data-orientation')
      bar.removeAttribute('data-reverse')
      for (const element of [bar, panel.current]) {
        for (const key of ['left', 'top', 'bottom', 'max-height'])
          element?.style.removeProperty(key)
      }
      return
    }
    const stage = bar.parentElement
    const currentOrientation = bar.dataset.orientation ?? 'vertical'
    bar.removeAttribute('data-reverse')
    bar.dataset.orientation = 'vertical'
    const vertical = measureToolbar(bar, grip.current)
    bar.dataset.orientation = 'horizontal'
    const horizontal = measureToolbar(bar, grip.current)
    bar.dataset.orientation = currentOrientation
    const sizes = { vertical, horizontal }
    const history = historyVisible && stage.querySelector('.history-panel')

    function reposition() {
      const origin = stage.getBoundingClientRect()
      const stageBox = {
        left: 0,
        top: parseFloat(getComputedStyle(stage).getPropertyValue('--window-titlebar-height')) || 0,
        width: origin.width,
        height: origin.height
      }
      if (!origin.width || !origin.height) return
      const moving = drag.current?.story ? null : drag.current
      if (!story) {
        // 用面板布局位置避让，忽略进出场的 transform。相对锚点始终基于完整舞台。
        if (history) stageBox.width = history.offsetLeft
        let position
        if (moving?.requested && !moving.toggle) {
          // 展开时沿用手柄越界转向。反向展开时镜像坐标，让手柄始终跟手。
          const request = moving.requested
          const reverse = moving.reverse
          const x = reverse ? stageBox.width - request.x : request.x
          const y = reverse ? stageBox.top + stageBox.height - request.y : request.y
          position = placeToolbar({ x, y, orientation: moving.orientation }, stageBox, sizes)
          moving.orientation = position.orientation
          position.reverse = reverse
          if (reverse) {
            const size = sizes[position.orientation]
            position.left = stageBox.width - position.left - size.width
            position.top = stageBox.top + stageBox.height - position.top - size.height
          }
        } else {
          let pinnedAt = anchor.current
          if (moving?.requested) {
            pinnedAt = {
              x: moving.requested.x / origin.width,
              y: moving.requested.y / origin.height,
              orientation: moving.orientation,
              reverse: moving.reverse
            }
          }
          if (pinnedAt && history)
            pinnedAt = { ...pinnedAt, x: (pinnedAt.x * origin.width) / stageBox.width }
          position = placeFromToggle(pinnedAt, stageBox, sizes)
        }
        bar.dataset.orientation = position.orientation
        bar.toggleAttribute('data-reverse', position.reverse)
        bar.style.left = position.left + 'px'
        bar.style.top = position.top + 'px'
        bar.style.bottom = 'auto'
      }
      const barBox = relativeRect(bar, origin)
      const orientation = bar.dataset.orientation
      const button = storyButton.current
      if (button) {
        const saved = storyAnchor.current
        let center = saved && { x: saved.x * origin.width, y: saved.y * origin.height }
        if (drag.current?.story && drag.current.requested) center = drag.current.requested
        const point = placeStoryButton(stageBox, barBox, button.getBoundingClientRect(), center)
        button.style.left = point.left + 'px'
        button.style.top = point.top + 'px'
        // 右侧的记录、提醒入口始终可以点击，拖走工具条后让入口归位。
        const handleY = origin.height * 0.34
        const blocksHandles =
          barBox.left + barBox.width > origin.width - 56 &&
          barBox.top < handleY + 72 &&
          barBox.top + barBox.height > handleY - 51
        const storyBlocks =
          point.left + button.offsetWidth > origin.width - 56 &&
          point.top < handleY + 72 &&
          point.top + button.offsetHeight > handleY - 51
        if (blocksHandles || storyBlocks)
          stage.style.setProperty(
            '--history-handle-right',
            origin.width -
              Math.min(
                blocksHandles ? barBox.left : Infinity,
                storyBlocks ? point.left : Infinity
              ) +
              8 +
              'px'
          )
        else stage.style.removeProperty('--history-handle-right')
      }
      const popup = panel.current
      if (popup) {
        const box = relativeRect(popup, origin)
        const list = popup.querySelector('.stage-wardrobe-list')
        // 列表已滚动时，仍用内容原高比较可用方向，避免误以为被压缩的面板能完整显示。
        const height = Math.min(
          356,
          box.height + (list ? list.scrollHeight - list.clientHeight : 0)
        )
        const position = placeWardrobe(
          { ...stageBox, width: origin.width },
          barBox,
          relativeRect(
            (theatre?.panel && adjust.current) ||
              (backgroundOpen && backgroundTrigger.current) ||
              trigger.current,
            origin
          ),
          { width: box.width, height },
          orientation === 'horizontal'
        )
        popup.style.left = position.left + 'px'
        popup.style.top = position.top + 'px'
        popup.style.maxHeight = Math.min(356, position.maxHeight) + 'px'
      }
    }

    layout.current = reposition
    reposition()
    const observer = new ResizeObserver(reposition)
    observer.observe(stage)
    if (history) observer.observe(history)
    if (panel.current) observer.observe(panel.current)
    return () => {
      observer.disconnect()
      stage.style.removeProperty('--history-handle-right')
    }
  }, [
    mobile,
    compact,
    historyVisible,
    target.chatId,
    open,
    backgroundOpen,
    theatre?.panel,
    theatre?.selected,
    theatre?.canFace,
    theatre?.degradedNote,
    story,
    anchor
  ])

  useLayoutEffect(() => {
    const changed = previousFold.current !== folded
    previousFold.current = folded
    if (!changed || mobile || story) return
    // 以实际开关为裁剪中心，四个展开方向共享同一段动画。拖动时立即结束裁剪。
    const bar = toolbar.current
    const rect = bar.getBoundingClientRect()
    const toggle = relativeRect(disclosure.current, rect)
    // 在两倍像素密度的屏幕上，合成动画用 px 裁剪时实测只走了半程。
    // 用各轴相对于工具栏的百分比，让末帧恰好只留下开关及其内边距。
    const top = ((toggle.top - 4) / rect.height) * 100
    const left = ((toggle.left - 4) / rect.width) * 100
    const right = ((rect.width - toggle.left - toggle.width - 4) / rect.width) * 100
    const bottom = ((rect.height - toggle.top - toggle.height - 4) / rect.height) * 100
    const circle = 'inset(' + [top, right, bottom, left].join('% ') + '% round 24px)'
    const full = 'inset(0% 0% 0% 0% round 16px)'
    const duration = folded ? 200 : 210
    const startClip = interruptedClip.current ?? (folded ? full : circle)
    interruptedClip.current = null
    const animation = bar.animate(
      { clipPath: [startClip, folded ? circle : full] },
      {
        duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration,
        easing: folded ? 'linear' : 'cubic-bezier(.2,.8,.2,1)',
        // 保留末帧直到 compact 提交，避免完成事件到达前露出整条工具栏。
        fill: folded ? 'forwards' : 'none'
      }
    )
    motion.current = animation
    animation.onfinish = () => {
      if (folded) setCompact(true)
      motion.current = null
    }
    return () => {
      // 连续点击时从当前裁剪范围反向过渡。
      if (animation.playState === 'running')
        interruptedClip.current = getComputedStyle(bar).clipPath
      animation.onfinish = null
      animation.cancel()
      motion.current = null
    }
  }, [folded, compact, mobile, story])

  useLayoutEffect(() => {
    if ((!open && !backgroundOpen) || suspended) return
    const dialog = panel.current
    if (!dialog.contains(document.activeElement))
      (
        dialog.querySelector('[data-background-option][aria-pressed="true"]') ??
        dialog.querySelector('[data-outfit-option][aria-pressed="true"]') ??
        dialog.querySelector('[data-outfit-option][data-selected="true"]') ??
        dialog.querySelector('[data-outfit-option]') ??
        dialog.querySelector('input[type="search"]') ??
        dialog.querySelector('header button')
      )?.focus()

    function dismissOutside(event) {
      // 打开上层对话框时保留背景面板，返回后可继续使用原来的搜索和滚动位置。
      if (backgroundOpen && event.target.closest('button[aria-haspopup="dialog"]')) return
      if (!dialog.contains(event.target) && !toolbar.current.contains(event.target)) {
        if (pickerDismiss?.current) {
          if (!event.target.closest('button,dialog,[popover]')) pickerDismiss.current()
          return
        }
        closeWardrobe?.()
        closeBackground()
      }
    }
    function dismissOnEscape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      if (pickerDismiss?.current) return pickerDismiss.current()
      closeWardrobe?.()
      closeBackground()
      if (onRestorePickerFocus?.()) return
      const button = backgroundOpen ? backgroundTrigger : trigger
      button.current?.focus()
    }
    const outsideEvent = pickerDismiss ? 'click' : 'pointerdown'
    document.addEventListener(outsideEvent, dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener(outsideEvent, dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [
    open,
    backgroundOpen,
    suspended,
    closeBackground,
    closeWardrobe,
    onRestorePickerFocus,
    pickerDismiss
  ])

  const activeTheatrePanel = Boolean(theatre?.panel)
  const closeTheatrePanel = theatre?.setPanel
  useEffect(() => {
    if (!activeTheatrePanel) return
    function dismissPanelOnEscape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeTheatrePanel?.(null)
      adjust.current?.focus()
    }
    document.addEventListener('keydown', dismissPanelOnEscape)
    return () => document.removeEventListener('keydown', dismissPanelOnEscape)
  }, [activeTheatrePanel, closeTheatrePanel])

  function start(event) {
    if (event.button !== 0 || drag.current) return
    suppressClick.current = false
    const bar = toolbar.current
    const handle = relativeRect(event.currentTarget, bar.parentElement.getBoundingClientRect())
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      story: event.currentTarget === storyButton.current,
      toggle: event.currentTarget === disclosure.current,
      handle: { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 },
      orientation: bar.dataset.orientation,
      reverse: bar.hasAttribute('data-reverse'),
      moved: false
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event) {
    const origin = drag.current
    if (origin?.pointerId !== event.pointerId) return
    const dx = event.clientX - origin.x
    const dy = event.clientY - origin.y
    if (!origin.moved && Math.hypot(dx, dy) < 3) return
    if (!origin.moved) motion.current?.finish()
    origin.moved = true
    origin.requested = { x: origin.handle.x + dx, y: origin.handle.y + dy }
    layout.current()
  }

  function end(event) {
    const origin = drag.current
    if (origin?.pointerId !== event.pointerId) return
    drag.current = null
    if (origin.moved) {
      suppressClick.current = true
      const bar = toolbar.current
      const stage = bar.parentElement.getBoundingClientRect()
      if (origin.story) {
        if (event.type !== 'pointerup') return layout.current()
        const rect = relativeRect(storyButton.current, stage)
        const { x, y } = relativeAnchor(rect, stage, 'vertical', false)
        storyAnchor.current = { x, y }
        try {
          platformHost().preferences.device.setItem('storyAnchor', JSON.stringify({ x, y }))
        } catch {
          // 禁用持久化时仍保留当前窗口中的定位。
        }
        return
      }
      anchor.current = relativeAnchor(
        relativeRect(disclosure.current, stage),
        stage,
        bar.dataset.orientation,
        bar.hasAttribute('data-reverse')
      )
      onPlace?.(anchor.current)
    }
  }

  function enterStory(event) {
    if (event.detail && suppressClick.current) return
    onExpand(event)
  }

  function toggleBackground() {
    theatre?.setPanel(null)
    background.toggle()
  }
  function finishBackground(keyboardApply = false) {
    closeBackground()
    if (keyboardApply && onRestorePickerFocus?.(true)) return
    backgroundTrigger.current?.focus()
  }
  function toggle() {
    theatre?.setPanel(null)
    if (open) closeWardrobe()
    else wardrobe?.show()
  }

  function close() {
    closeWardrobe?.()
    trigger.current?.focus()
  }

  function manage(formId) {
    close()
    wardrobe.onManage(formId)
  }

  function toggleFacing() {
    theatre.face(theatre.inward ? 'screen' : 'face-to-face')
  }

  function toggleStagePanel() {
    closeBackground()
    closeWardrobe?.()
    theatre.setPanel(theatre.panel ? null : 'position')
  }

  function preserveInputFocus(event) {
    if (document.activeElement?.matches('textarea')) event.preventDefault()
  }

  let wardrobeTitle = '切换服装'
  if (locked) wardrobeTitle = '回放结束后可更换服装'
  else if (!theatre && wardrobe?.role?.forms?.length > 1 && wardrobe.activeFormName)
    wardrobeTitle = '人格与服装（当前：' + wardrobe.activeFormName + '）'

  function increase() {
    onZoom(1.1)
  }

  function decrease() {
    onZoom(1 / 1.1)
  }

  // 剧情把工具按钮放进同一菜单，预览面板仍相对整个舞台布局。
  const buttons = (
    <div
      className="stage-toolbar"
      data-folded={compact || undefined}
      data-closing={(folded && !compact) || undefined}
      ref={toolbar}
      role="group"
      aria-label="舞台工具"
      onKeyDown={escapeTools}
    >
      <button
        ref={grip}
        className="toolbar-grip"
        aria-label="拖动舞台工具栏"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onLostPointerCapture={end}
      >
        <GripHorizontal size={16} />
      </button>
      {!mobile && theatre && (
        <Button
          ref={adjust}
          className="toolbar-section-end"
          variant="ghost"
          size="icon"
          aria-label="调整舞台"
          aria-expanded={Boolean(theatre.panel)}
          disabled={!theatre.actors.length}
          onClick={toggleStagePanel}
        >
          <Move size={16} />
        </Button>
      )}
      {!mobile && !theatre && (
        <>
          <Button variant="ghost" size="icon" aria-label="放大角色" onClick={increase}>
            <ZoomIn />
          </Button>
          <Button variant="ghost" size="icon" aria-label="缩小角色" onClick={decrease}>
            <ZoomOut />
          </Button>
          <Button
            className="toolbar-reset toolbar-section-end"
            variant="ghost"
            size="icon"
            aria-label="重置角色视图"
            onClick={onReset}
          >
            <RotateCcw />
          </Button>
        </>
      )}
      <hr />
      <Button
        ref={trigger}
        variant="ghost"
        size="icon"
        aria-label="切换服装"
        title={wardrobeTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={!wardrobe || locked}
        onClick={localPicker ? () => localPicker('outfits') : toggle}
      >
        <Shirt />
        {mobile && <span>换装</span>}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        ref={backgroundTrigger}
        aria-label="切换背景"
        title={locked ? '回放结束后可更换背景' : '切换背景'}
        aria-haspopup="dialog"
        aria-expanded={backgroundOpen}
        disabled={(!localPicker && !background.available) || locked}
        onClick={localPicker ? () => localPicker('background') : toggleBackground}
      >
        <Picture />
        {mobile && <span>背景</span>}
      </Button>
      {mobile && theatre?.canFace && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={theatre.inward ? '切换为面向屏幕' : '切换为面对面'}
          title={theatre.inward ? '当前面对面，点击面向屏幕' : '当前面向屏幕，点击面对面'}
          disabled={locked}
          onClick={toggleFacing}
        >
          <FacingIcon inward={theatre.inward} />
          {story && <span>朝向</span>}
        </Button>
      )}
      {!mobile && !story && <StageMuteButton sound={sound} />}
      {!story && mobile && (
        <Button variant="ghost" size="icon" aria-label="隐藏界面" onClick={onHide}>
          <EyeOff />
          <span>隐藏</span>
        </Button>
      )}
      {mobile && adjusted && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="恢复构图"
          title="恢复构图"
          onClick={onReset}
        >
          <RotateCcw />
          {story && <span>复位</span>}
        </Button>
      )}
      {!story && (
        <Button
          variant="ghost"
          size="icon"
          className="toolbar-toggle"
          ref={disclosure}
          onPointerDown={mobile ? undefined : start}
          onPointerMove={move}
          onPointerUp={end}
          onLostPointerCapture={end}
          onClick={toggleTools}
          aria-expanded={!folded}
          aria-label={folded ? '展开舞台工具' : '收起舞台工具'}
          title={folded ? '舞台工具（可拖动）' : '收起舞台工具（可拖动）'}
        >
          <SlidersHorizontal />
          <X />
        </Button>
      )}
    </div>
  )
  return (
    <>
      {!story && !mobile && (
        <Button
          ref={storyButton}
          className="desktop-story"
          variant="ghost"
          aria-label="进入剧情模式"
          title="进入剧情模式（可拖动）"
          onMouseDown={preserveInputFocus}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onLostPointerCapture={end}
          onClick={enterStory}
        >
          <Clapperboard />
          剧情
        </Button>
      )}
      {storySlot ? createPortal(buttons, storySlot) : buttons}
      {backgroundOpen && (
        <BackgroundPicker
          pickerDismiss={pickerDismiss}
          mobile={mobile}
          {...background}
          panelRef={panel}
          onClose={finishBackground}
        />
      )}
      {theatre?.panel && (
        <section
          className="stage-wardrobe theatre-stage-panel"
          ref={panel}
          role="dialog"
          aria-label="调整舞台"
        >
          <header className="theatre-stage-header">
            {theatre.canFace ? (
              <div className="theatre-panel-tabs" role="group" aria-label="舞台设置">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={theatre.panel === 'position'}
                  onClick={() => theatre.setPanel('position')}
                >
                  站位
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={theatre.panel === 'orientation'}
                  onClick={() => theatre.setPanel('orientation')}
                >
                  朝向
                </Button>
              </div>
            ) : (
              <h2 className="theatre-stage-title">调整站位</h2>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="theatre-stage-close"
              aria-label="完成舞台调整"
              onClick={() => theatre.setPanel(null)}
            >
              <X size={16} />
            </Button>
          </header>
          {theatre.panel === 'position' && (
            <>
              {theatre.selected == null ? (
                <p className="theatre-panel-hint">点击或拖动画面中的角色</p>
              ) : (
                <div className="theatre-position-body">
                  <div className="theatre-position-actor">
                    <strong>{theatre.actors[theatre.selected]?.displayName}</strong>
                    <span>拖动画面调整位置</span>
                  </div>
                  <div className="theatre-position-controls">
                    <div className="theatre-zoom-group" role="group" aria-label="缩放演员">
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="放大选中演员"
                        onClick={increase}
                      >
                        <ZoomIn size={16} />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="缩小选中演员"
                        onClick={decrease}
                      >
                        <ZoomOut size={16} />
                      </Button>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="theatre-position-reset"
                      onClick={onReset}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      重置位置
                    </Button>
                  </div>
                </div>
              )}
              {theatre.degradedNote && (
                <p className="theatre-panel-note theatre-degraded-note">{theatre.degradedNote}</p>
              )}
            </>
          )}
          {theatre.canFace && theatre.panel === 'orientation' && (
            <div className="theatre-orientation-body">
              <div className="theatre-segmented" role="group" aria-label="角色朝向">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={!theatre.inward}
                  onClick={() => theatre.face('screen')}
                >
                  面向屏幕
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={theatre.inward}
                  onClick={() => theatre.face('face-to-face')}
                >
                  面对面
                </Button>
              </div>
            </div>
          )}
        </section>
      )}
      {wardrobe && (
        <StageWardrobe
          pickerDismiss={pickerDismiss}
          key={JSON.stringify([target.characterId, target.chatId, Boolean(pickerDismiss && open)])}
          {...wardrobe}
          open={open}
          panelRef={panel}
          id={id}
          onManage={manage}
          onClose={close}
        />
      )}
    </>
  )
}
