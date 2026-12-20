/** @typedef {{left: number, top: number, width: number, height: number}} StageRect 舞台局部坐标中的矩形。 */
const gap = 8
const rightInset = 20
const topInset = 12
/** @typedef {{width: number, height: number, gripX: number, gripY: number}} ToolbarSize 工具栏尺寸及手柄中心相对工具栏的位置。 */
/**
 * @typedef {{x:number,y:number,orientation:'vertical'|'horizontal',reverse:boolean}} ToolAnchor 舞台内开关中心的相对坐标及展开方向。
 * @param {ToolAnchor|null} saved 上次松手位置。
 * @param {StageRect} stage 舞台可用范围，顶部预留原生按钮。
 * @param {Record<'horizontal'|'vertical',ToolbarSize>} sizes 横竖实测大小。
 * @returns {object} 尽量保持开关中心不动，空间不足时向另一侧展开。
 */
export function placeFromToggle(saved, stage, sizes) {
  const x = saved ? saved.x * stage.width : stage.width - rightInset - 24
  const y = saved ? saved.y * stage.height : stage.top + topInset + 24
  const orientation = saved?.orientation ?? 'vertical'
  const reverse = saved ? (saved.reverse ?? false) : true
  const directions = [orientation, orientation === 'vertical' ? 'horizontal' : 'vertical']
  let best
  for (const axis of directions) {
    const { width, height } = sizes[axis]
    // 记录展开后舞台可能放不下原先的横排，此时只临时换向。
    if (width > stage.width - 2 * gap && sizes.vertical.width <= stage.width - 2 * gap) continue
    for (const flip of [reverse, !reverse]) {
      const horizontal = axis === 'horizontal'
      const dx = horizontal && !flip ? width - 24 : 24
      const dy = !horizontal && !flip ? height - 24 : 24
      const left = clamp(x - dx, gap, stage.width - width - gap)
      const top = clamp(y - dy, stage.top + gap, stage.height - height - gap)
      const distance = Math.hypot(left + dx - x, top + dy - y)
      if (!best || distance < best.distance)
        best = { left, top, orientation: axis, reverse: flip, distance }
      if (distance < 0.5) return best
    }
  }
  return best
}

/**
 * @param {StageRect} stage 可见舞台，已扣除聊天记录。
 * @param {StageRect} toolbar 当前工具条，含用户自定义位置。
 * @param {{width:number,height:number}} button 剧情入口的实际尺寸。
 * @returns {{left:number,top:number}} 入口靠右，遇到工具条优先排在它左侧。
 */
export function placeStoryButton(stage, toolbar, button) {
  const left = stage.width - rightInset - button.width
  const top = stage.top + topInset + (48 - button.height) / 2
  const bottom = toolbar.top + toolbar.height
  if (
    toolbar.left + toolbar.width + gap <= left ||
    toolbar.top >= top + button.height + gap ||
    bottom + gap <= top
  )
    return { left, top }
  const beside = toolbar.left - gap - button.width
  if (beside >= gap) return { left: beside, top }
  return { left, top: bottom + gap }
}

/** @param {StageRect} toggle 相对于舞台的开关矩形。 @param {StageRect} stage 舞台尺寸。
 * @param {'vertical'|'horizontal'} orientation 当前排列。 @param {boolean} reverse 是否反向展开。
 * @returns {ToolAnchor} 跨窗口尺寸保存的定位信息。 */
export function relativeAnchor(toggle, stage, orientation, reverse) {
  return {
    x: clamp((toggle.left + toggle.width / 2) / stage.width, 0, 1),
    y: clamp((toggle.top + toggle.height / 2) / stage.height, 0, 1),
    orientation,
    reverse
  }
}

const turnDistance = 100
const rightClearance = 100

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max))
}

/**
 * @param {{x: number, y: number, orientation: 'horizontal'|'vertical'}} anchor 未约束的手柄中心和当前朝向。
 * @param {StageRect} stage 舞台边界。
 * @param {Record<'horizontal'|'vertical', ToolbarSize>} sizes 两个朝向下的实测尺寸。
 * @returns {{left: number, top: number, orientation: 'horizontal'|'vertical', x: number, y: number}} 舞台内工具栏位置和手柄中心。
 */
export function placeToolbar(anchor, stage, sizes) {
  const row = sizes.horizontal
  const column = sizes.vertical
  const rightRoom = stage.width - gap - (anchor.x - row.gripX + row.width)
  const bottomRoom = stage.height - gap - (anchor.y - column.gripY + column.height)
  const rowFits = row.width <= stage.width - 2 * gap
  const columnFits = column.height <= stage.height - stage.top - 2 * gap
  let orientation = anchor.orientation
  // 用指针请求的位置计算越界距离，工具栏贴边停住后仍可继续推动手柄。
  if (orientation === 'horizontal') {
    if (!rowFits || (rightRoom <= -turnDistance && columnFits)) orientation = 'vertical'
  } else if (
    rowFits &&
    (!columnFits || (bottomRoom <= -turnDistance && rightRoom >= rightClearance))
  ) {
    // 保留回转需要的横向余量，避免在右下角来回切换。
    orientation = 'horizontal'
  }

  const size = sizes[orientation]
  const left = clamp(anchor.x - size.gripX, gap, stage.width - size.width - gap)
  const top = clamp(anchor.y - size.gripY, stage.top + gap, stage.height - size.height - gap)
  return { left, top, orientation, x: left + size.gripX, y: top + size.gripY }
}

/**
 * @param {StageRect} stage 可用舞台区域。
 * @param {StageRect} toolbar 工具栏矩形。
 * @param {StageRect} trigger 服装按钮矩形。
 * @param {{width: number, height: number}} size 面板的理想大小。
 * @param {boolean} horizontal 工具栏是否横排。
 * @returns {{left: number, top: number, maxHeight: number}} 舞台内靠近工具栏的面板位置和可用高度。
 */
export function placeWardrobe(stage, toolbar, trigger, size, horizontal) {
  const minTop = stage.top + gap
  const maxBottom = stage.height - gap
  const maxLeft = stage.width - size.width - gap
  const aligned = clamp(horizontal ? toolbar.left : trigger.left, gap, maxLeft)
  const leftSide = toolbar.left - size.width - gap
  const rightSide = toolbar.left + toolbar.width + gap
  const candidates = {
    above: {
      left: aligned,
      min: minTop,
      max: toolbar.top - gap,
      top: toolbar.top - gap - size.height
    },
    below: {
      left: aligned,
      min: toolbar.top + toolbar.height + gap,
      max: Infinity,
      top: toolbar.top + toolbar.height + gap
    },
    left: { left: leftSide, min: minTop, max: Infinity, top: trigger.top },
    right: { left: rightSide, min: minTop, max: Infinity, top: trigger.top }
  }
  const sides = leftSide >= gap && rightSide > maxLeft ? ['left', 'right'] : ['right', 'left']
  const order = horizontal ? ['above', ...sides, 'below'] : [...sides, 'above', 'below']
  let best
  for (const side of order) {
    const { left, min, max, top } = candidates[side]
    if (left < gap || left > maxLeft) continue
    const end = Math.min(max, maxBottom)
    const maxHeight = end - min
    if (maxHeight <= 0) continue
    const result = {
      left,
      top: clamp(top, min, end - Math.min(size.height, maxHeight)),
      maxHeight
    }
    if (maxHeight >= size.height) return result
    if (!best || maxHeight > best.maxHeight) best = result
  }

  // 极小窗口的四周都放不下时，使用舞台可用高度供列表内部滚动。
  if (!best || best.maxHeight < 132)
    return { left: aligned, top: minTop, maxHeight: Math.max(0, maxBottom - minTop) }
  return best
}
