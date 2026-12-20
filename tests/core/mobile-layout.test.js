import { describe, expect, test, vi } from 'vitest'
import { installAndroidViewport } from '../../src/renderer/src/mobile/android-viewport.js'
import { keyboardViewport } from '../../src/renderer/src/mobile/keyboard.js'
import { mobileFrame, sheetStops, snapSheet } from '../../src/renderer/src/mobile/geometry.js'
import { defaultStageLayout } from '../../src/renderer/src/performance/stage-layout.js'

describe('移动端对话的停靠位置', () => {
  test('收起保留把手，键盘打开优先留出表情，极小时临时占满', () => {
    expect(sheetStops(844, 62)).toEqual([106, 422, 844])
    expect(sheetStops(490, 60)).toEqual([104, 304, 490])
    expect(sheetStops(330, 120)).toEqual([164, 330, 330])
  })
  test('轻触抖动不换档，短拖换一档，快拖和长拖可跨档', () => {
    const stops = sheetStops(800, 60)
    expect(snapSheet(1, 4, 2, stops)).toBe(1)
    expect(snapSheet(0, 65, 0.2, stops)).toBe(1)
    expect(snapSheet(2, -65, -0.2, stops)).toBe(1)
    expect(snapSheet(2, -90, -2, stops)).toBe(0)
    expect(snapSheet(0, 580, 0.3, stops)).toBe(2)
  })
})

describe('移动舞台构图', () => {
  const solo = {
    width: 390,
    height: 844,
    slot: 0,
    version: 'v3',
    zoom: 1,
    layout: defaultStageLayout('v3'),
    bounds: { width: 500, height: 1500 }
  }
  test('头顶留白，半身模型下缘不悬空', () => {
    const frame = mobileFrame(solo)
    expect(frame.y / solo.height).toBeCloseTo(0.09)
    expect(frame.modelScale * solo.bounds.width).toBeLessThan(solo.width)
    const bust = mobileFrame({
      ...solo,
      version: 'v2',
      layout: defaultStageLayout('v2'),
      bounds: { width: 730, height: 800 }
    })
    expect(bust.y + bust.modelScale * 800).toBeGreaterThanOrEqual(solo.height)
  })
  test('剧情留白独立于普通构图，用户平移仍然生效', () => {
    const landscape = { ...solo, width: 844, height: 390 }
    const frame = mobileFrame({ ...landscape, story: true })
    expect(frame.y / landscape.height).toBeCloseTo(0.12)
    expect(mobileFrame(landscape).y / landscape.height).toBeCloseTo(0.09)
    const layout = { ...solo.layout, offsetY: 114 }
    expect(mobileFrame({ ...landscape, layout, story: true }).y).toBeCloseTo(
      frame.y + 50 * frame.scale
    )
  })
  test('主次切换不改左右站位、用户缩放及平移', () => {
    const layout = Object.freeze({ scale: 2, offsetX: 20, offsetY: 40 })
    const primary = mobileFrame({ ...solo, layout, slot: -1 })
    const secondary = mobileFrame({ ...solo, layout, slot: -1, secondary: true })
    expect(secondary.modelScale).toBeLessThan(primary.modelScale)
    expect(secondary.x).toBe(primary.x)
    expect(primary.x).toBeLessThan(solo.width / 2)
    expect(mobileFrame({ ...solo, layout, slot: 1 }).x).toBeGreaterThan(solo.width / 2)
  })
})

describe('Android Edge 实机视口序列', () => {
  const portrait = { width: 384, height: 686, focused: false, inset: 0, navigation: 20 }
  const initial = keyboardViewport(portrait, null)
  test('同步缩放时可视区与窗口一样高，保留键盘状态并过滤收起时的中间高度', () => {
    const open = { ...portrait, focused: true }
    const first = keyboardViewport({ ...open, height: 382 }, initial)
    const keyboard = keyboardViewport({ ...open, height: 454 }, first)
    expect(keyboard).toMatchObject({ keyboard: true, height: 454, baseline: 686 })
    // 系统滑动返回可能保留焦点，不能仅凭焦点继续扣减。
    const closing = keyboardViewport({ ...open, height: 758 }, keyboard)
    expect(closing).toMatchObject({ height: 686, keyboard: false, overshoot: true })
    expect(keyboardViewport(open, keyboard)).toEqual(initial)
  })
  test('旋转后重新取基准，全屏按键盘覆盖和系统导航区计算，只扣一次', () => {
    const landscape = { ...portrait, width: 853, height: 384, layoutHeight: 384, focused: true }
    const rotated = keyboardViewport(landscape, initial)
    expect(rotated).toMatchObject({ keyboard: false, baseline: 384 })
    const open = { ...landscape, inset: 252 }
    const keyboard = keyboardViewport(open, rotated)
    expect(keyboard).toMatchObject({ keyboard: true, height: 112, width: 853 })
    expect(keyboardViewport({ ...open, height: 112 }, keyboard).height).toBe(112)
    expect(keyboardViewport({ ...open, navigation: 0 }, keyboard).height).toBe(132)
    expect(keyboardViewport(landscape, keyboard)).toEqual(rotated)
  })
  test('保留仅可见视口缩小的浏览器回退路径，非输入状态正常缩放', () => {
    const reduced = { ...portrait, height: 402 }
    expect(keyboardViewport(reduced, initial).keyboard).toBe(false)
    expect(keyboardViewport({ ...reduced, visualKeyboard: true }, initial)).toMatchObject({
      keyboard: true,
      height: 402
    })
  })
})

describe('移动端浏览器软键盘', () => {
  test('小米窗口与可见区同步缩放，收键盘的临时高度不会带动记录栏回弹', () => {
    const portrait = { width: 384, height: 689, focused: false }
    const initial = keyboardViewport(portrait, null)
    const open = keyboardViewport({ ...portrait, focused: true, height: 451 }, initial)
    expect(open).toMatchObject({ keyboard: true, height: 451, baseline: 689 })
    const closing = keyboardViewport({ ...portrait, height: 744 }, open)
    expect(closing).toMatchObject({ keyboard: false, height: 689, overshoot: true })
    expect(keyboardViewport(portrait, open)).toEqual(initial)
  })

  test('Chrome 竖屏只取可见高度，横屏覆盖时系统手势条不重复扣减', () => {
    const initial = keyboardViewport({ width: 384, height: 734 }, null)
    const portrait = keyboardViewport({ width: 384, height: 450, visualKeyboard: true }, initial)
    expect(portrait).toMatchObject({ height: 450, keyboard: true })
    for (const height of [364, 384]) {
      const landscape = { width: 810, height, layoutHeight: 385, inset: 252, navigation: 0 }
      expect(keyboardViewport(landscape, portrait)).toMatchObject({ height: 133, keyboard: true })
    }
  })
})

test.each([true, false])('Chrome 只在全屏开孔重复扣宽时调整视口，键盘覆盖支持 %s', (supported) => {
  const original = 'width=device-width, initial-scale=1.0, viewport-fit=cover'
  const meta = { content: original }
  const probe = { style: {}, offsetHeight: supported ? 0 : 1 }
  const page = {
    documentElement: { hasAttribute: () => false },
    querySelector: () => meta,
    createElement: () => probe,
    body: { append: vi.fn() },
    fullscreenElement: null
  }
  const browser = { innerWidth: 810, innerHeight: 364, screen: { width: 854, height: 385 } }
  vi.stubGlobal('navigator', { userAgent: 'Android Chrome/159.0 Mobile Safari/537.36' })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', page)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    }
  )
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (name) => (name === '--safe-l' ? '43px' : '0px')
  }))
  try {
    const measure = installAndroidViewport(vi.fn())
    measure(true, false, true)
    expect(meta.content).toBe(original)
    page.fullscreenElement = {}
    browser.innerWidth = 853
    measure(true, false, true)
    expect(meta.content).toBe(original)
    browser.innerWidth = 810
    measure(true, false, true)
    expect(meta.content).toContain('viewport-fit=auto')
    expect(meta.content.includes('overlays-content')).toBe(supported)
    if (supported) {
      probe.offsetHeight = 252
      expect(measure(true, true, false)).toEqual({ inset: 252, navigation: 0, layoutHeight: 385 })
      probe.offsetHeight = 0
    }
    measure(true, true, false)
    expect(meta.content).toBe(original)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('Android 宿主已处理系统栏和输入法，不再安装 Chrome 浏览器的视口修正', () => {
  vi.stubGlobal('document', { documentElement: { hasAttribute: (key) => key === 'data-android' } })
  try {
    expect(installAndroidViewport(vi.fn())).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})
