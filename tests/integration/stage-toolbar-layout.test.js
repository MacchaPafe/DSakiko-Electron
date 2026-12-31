import { expect, test } from 'vitest'
import {
  placeToolbar,
  placeFromToggle,
  placeStoryButton,
  relativeAnchor,
  placeWardrobe
} from '../../src/renderer/src/features/home/stage-toolbar-layout.js'

const stage = { left: 0, top: 32, width: 744, height: 680 }

const sizes = {
  horizontal: { width: 288, height: 48, gripX: 24, gripY: 24 },
  vertical: { width: 48, height: 281, gripX: 24, gripY: 16 }
}

test('贴边后再向受限方向移动 100 像素才转向，空旷处保留朝向', () => {
  const x = 100
  const y = 507
  const bottomEdge = placeToolbar({ x, y: 407, orientation: 'vertical' }, stage, sizes)
  expect(bottomEdge).toMatchObject({ x, y: 407, orientation: 'vertical' })
  expect(placeToolbar({ ...bottomEdge, y: y - 1 }, stage, sizes)).toEqual(bottomEdge)
  const row = placeToolbar({ x, y, orientation: 'vertical' }, stage, sizes)
  expect(row).toMatchObject({ x, y, orientation: 'horizontal' })
  const higher = placeToolbar({ ...row, y: 250 }, stage, sizes)
  expect(higher).toMatchObject({ y: 250, orientation: 'horizontal' })
  const lower = placeToolbar({ ...higher, y: 315 }, stage, sizes)
  expect(lower).toMatchObject({ y: 315, orientation: 'horizontal' })
  const nearRight = placeToolbar({ ...lower, x: 472 }, stage, sizes)
  expect(nearRight).toMatchObject({ x: 472, y: 315, orientation: 'horizontal' })
  expect(placeToolbar({ ...nearRight, x: 571 }, stage, sizes)).toEqual(nearRight)
  const column = placeToolbar({ ...nearRight, x: 572 }, stage, sizes)
  expect(column).toMatchObject({ x: 572, y: 315, orientation: 'vertical' })
  const corner = placeToolbar({ ...column, x: 373, y }, stage, sizes)
  expect(corner.orientation).toBe('vertical')
  const clear = placeToolbar({ ...corner, x: 372, y }, stage, sizes)
  expect(clear.orientation).toBe('horizontal')
})

test('工具栏可以拖过舞台下方，抵达舞台底边后限位', () => {
  const target = { x: 300, y: 600, orientation: 'horizontal' }
  expect(placeToolbar(target, stage, sizes)).toMatchObject({ x: 300, y: 600 })
  const preview = placeToolbar({ ...target, y: 710 }, stage, sizes)
  expect(preview).toMatchObject({ top: 624, y: 648, orientation: 'horizontal' })
  expect(placeToolbar(preview, stage, sizes)).toEqual(preview)
})

test('服装面板随右侧工具栏向左，随底部工具栏向上，定位只受舞台边界影响', () => {
  const rightBar = { left: 688, top: 350, width: 48, height: 242 }
  const bottomBar = { left: 20, top: 454, width: 242, height: 48 }
  const trigger = { left: 692, top: 515, width: 40, height: 40 }
  const size = { width: 272, height: 200 }
  const beside = placeWardrobe(stage, rightBar, trigger, size, false)
  expect(beside.left + size.width).toBeLessThan(rightBar.left)
  expect(beside.top + size.height).toBe(stage.height - 8)
  const above = placeWardrobe(stage, bottomBar, trigger, size, true)
  expect(above.left).toBe(bottomBar.left)
  expect(above.top + size.height).toBeLessThan(bottomBar.top)
})

test('未定位时右上角向下展开，剧情入口避让开关，旧版左下角锚点仍向上展开', () => {
  const position = placeFromToggle(null, stage, sizes)
  expect(position).toMatchObject({ left: 676, top: 44, orientation: 'vertical', reverse: true })
  const story = { width: 88, height: 44 }
  expect(placeStoryButton(stage, { ...position, ...sizes.vertical }, story)).toEqual({
    left: 580,
    top: 46
  })
  const saved = {
    x: 48 / stage.width,
    y: 626 / stage.height,
    orientation: 'vertical',
    reverse: false
  }
  const old = placeFromToggle(saved, stage, sizes)
  expect(old).toMatchObject({ left: 24, top: 369, orientation: 'vertical', reverse: false })
  expect(placeStoryButton(stage, { ...old, ...sizes.vertical }, story)).toEqual({
    left: 636,
    top: 46
  })
})

test('开关向四边展开，收起中心在窗口缩放后保持相对位置', () => {
  const sizes = {
    vertical: { width: 48, height: 420 },
    horizontal: { width: 432, height: 48 }
  }
  for (const [x, y, orientation, reverse] of [
    [56, 74, 'vertical', true],
    [70, 620, 'vertical', false],
    [80, 310, 'horizontal', true],
    [680, 310, 'horizontal', false]
  ]) {
    const saved = relativeAnchor(
      { left: x - 20, top: y - 20, width: 40, height: 40 },
      stage,
      orientation,
      !reverse
    )
    const position = placeFromToggle(saved, stage, sizes)
    expect(position).toMatchObject({ orientation, reverse })
    expect(position.distance).toBeCloseTo(0)
    const larger = placeFromToggle(saved, { ...stage, width: 1488, height: 1360 }, sizes)
    expect(larger.distance).toBeCloseTo(0)
  }
  const edge = placeFromToggle(
    { x: 0, y: 0, orientation: 'vertical', reverse: false },
    stage,
    sizes
  )
  expect(edge).toMatchObject({ left: 8, top: 40, reverse: true })
})

test('单独移动剧情入口时保持给定中心，避让菜单、标题栏和窗口边缘', () => {
  const button = { width: 88, height: 44 }
  const bar = { left: 676, top: 44, width: 48, height: 48 }
  expect(placeStoryButton(stage, bar, button, { x: 200, y: 400 })).toEqual({ left: 156, top: 378 })
  expect(placeStoryButton(stage, bar, button, { x: -10, y: 0 })).toEqual({ left: 8, top: 40 })
  expect(placeStoryButton(stage, bar, button, { x: 900, y: 800 })).toEqual({ left: 648, top: 628 })
  const placed = placeStoryButton(stage, bar, button, { x: 700, y: 67 })
  expect(placed.top >= 100 || placed.left + 88 <= 668).toBe(true)
})
