import { afterEach, expect, test, vi } from 'vitest'
import { resolveTheatreStageState } from '../../src/renderer/src/features/home/theatre-stage.js'

vi.mock('pixi.js', () => ({ Application: class {}, RenderTexture: {}, Ticker: {} }))
vi.mock('pixi-live2d-display', () => ({
  Live2DModel: { registerTicker() {} },
  MotionPriority: { FORCE: 3 }
}))
vi.mock('../../src/renderer/src/performance/live2d-preview.js', () => ({
  Live2DPreview: class {
    constructor() {
      this.app = { ticker: { add() {} } }
    }
    setVisible() {}
    fit() {}
    clear() {}
    destroy() {}
  }
}))

const { StageController } = await import('../../src/renderer/src/features/home/stage-controller.js')

const actors = [
  { id: 'sakiko', displayName: '祥子' },
  { id: 'anon', displayName: '爱音' }
]

afterEach(() => {
  vi.unstubAllGlobals()
})

test('resolveTheatreStageState 在首帧未就绪与双方支持时准确决定朝向页签', () => {
  expect(
    resolveTheatreStageState({
      actors,
      sides: null,
      orientation: 'face-to-face',
      requestedPanel: 'position'
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: 'position',
    degradedNote: ''
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [undefined, undefined],
      orientation: 'face-to-face',
      requestedPanel: 'position'
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: 'position',
    degradedNote: ''
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [true, true],
      orientation: 'screen',
      requestedPanel: 'orientation'
    })
  ).toEqual({
    canFace: true,
    inward: false,
    panel: 'orientation',
    degradedNote: ''
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [true, true],
      orientation: 'face-to-face',
      requestedPanel: 'orientation'
    })
  ).toEqual({
    canFace: true,
    inward: true,
    panel: 'orientation',
    degradedNote: ''
  })
})

test('resolveTheatreStageState 在不支持面对面时隐藏朝向并按保存偏好输出降级说明', () => {
  expect(
    resolveTheatreStageState({
      actors,
      sides: [false, true],
      orientation: 'screen',
      requestedPanel: 'orientation'
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: 'position',
    degradedNote: ''
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [false, true],
      orientation: 'face-to-face',
      requestedPanel: 'orientation'
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: 'position',
    degradedNote: '祥子的服装不支持面对面，已暂改为面向屏幕'
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [false, false],
      orientation: 'face-to-face',
      requestedPanel: 'position'
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: 'position',
    degradedNote: '祥子、爱音的服装不支持面对面，已暂改为面向屏幕'
  })

  expect(
    resolveTheatreStageState({
      actors,
      sides: [false, true],
      orientation: 'face-to-face',
      requestedPanel: null
    })
  ).toEqual({
    canFace: false,
    inward: false,
    panel: null,
    degradedNote: '祥子的服装不支持面对面，已暂改为面向屏幕'
  })
})

test('StageController.select 切换小剧场时清空旧的 sides 能力缓存', async () => {
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove() {} })
  })
  const element = {
    appendChild() {},
    classList: { toggle() {} },
    addEventListener() {},
    removeEventListener() {}
  }
  const listeners = new Map()
  const stage = new StageController(
    {
      performance: {
        observe(sequenceId, callback) {
          listeners.set(sequenceId, callback)
          return () => listeners.delete(sequenceId)
        }
      }
    },
    () => {}
  )
  stage.mount(element)

  try {
    await stage.select(null, 'chat-1', 'seq-1', undefined, true)
    listeners.get('seq-1')({
      scene: {
        slots: [
          { id: 'sakiko', supportsInward: true, presentation: { model: { id: 'm1' } } },
          { id: 'anon', supportsInward: true, presentation: { model: { id: 'm2' } } }
        ]
      }
    })
    expect(stage.state.sides).toEqual([true, true])

    await stage.select(null, 'chat-2', 'seq-2', undefined, true)
    expect(stage.state.sides).toBeNull()

    listeners.get('seq-2')({
      scene: {
        slots: [
          { id: 'sakiko', supportsInward: false, presentation: { model: { id: 'm3' } } },
          { id: 'anon', supportsInward: true, presentation: { model: { id: 'm2' } } }
        ]
      }
    })
    expect(stage.state.sides).toEqual([false, true])
  } finally {
    stage.dispose()
  }
})

test('舞台替换失效的模型地址，换装后不再接受旧模型重建', async () => {
  const { StageActor } = await import('../../src/renderer/src/features/home/stage-actor.js')
  const recover = new Map()
  const client = {
    assets: {
      access: async ({ id }, changed) => {
        recover.set(id, changed)
        return { leaseId: id, url: id }
      },
      releaseAccess: vi.fn(async () => {})
    }
  }
  const actor = new StageActor(client, () => {}, {})
  actor.surface = { model: {}, show: vi.fn(async () => true), destroy() {} }
  await actor.showModel({ model: { id: 'a' } })
  recover.get('a')({ leaseId: 'a', url: 'renewed' })
  await actor.pendingModel.promise
  expect(actor.surface.show.mock.calls.at(-1)[0]).toBe('renewed')
  expect(client.assets.releaseAccess).not.toHaveBeenCalled()
  await actor.showModel({ model: { id: 'b' } })
  recover.get('a')({ leaseId: 'a', url: 'obsolete' })
  expect(actor.surface.show.mock.calls.at(-1)[0]).toBe('b')
  expect(client.assets.releaseAccess).toHaveBeenCalledWith('a')
  actor.dispose()
})

test('手机按剧场、演员、服装隔离站位，退出手机布局时还原桌面站位', async () => {
  const { StageActor } = await import('../../src/renderer/src/features/home/stage-actor.js')
  const { StageLayouts, defaultStageLayout } =
    await import('../../src/renderer/src/performance/stage-layout.js')
  const actor = new StageActor({}, () => {}, {})
  actor.surface = { model: {}, adapter: { version: 'v3' }, fit() {} }
  actor.modelKey = 'model'
  actor.state.shownOutfitKey = 'same-package'
  actor.mobileLayouts = new StageLayouts()
  const desktop = { scale: 2, offsetX: 90, offsetY: 13 }
  const local = { scale: 1.25, offsetX: 5, offsetY: 23 }
  actor.frame('story-a/left/spring', desktop)
  expect(actor.layout()).toEqual(defaultStageLayout('v3'))
  actor.applyLayout(local)
  expect(actor.hasMobileFrame()).toBe(true)
  for (const scope of ['story-b/left/spring', 'story-a/right/spring', 'story-a/left/summer']) {
    actor.frame(scope, desktop)
    expect(actor.hasMobileFrame()).toBe(false)
    expect(actor.layout()).toEqual(defaultStageLayout('v3'))
  }
  actor.frame('story-a/left/spring', desktop)
  expect(actor.layout()).toEqual(local)
  actor.mobileLayouts = null
  actor.restoreLayout()
  expect(actor.layout()).toEqual(desktop)
})

test('小剧场选取实际触点覆盖的网格，两者重叠时选最近的角色', async () => {
  const { actorAt } = await import('../../src/renderer/src/mobile/stage-gestures.js')
  function actor(left, visible) {
    const coreModel = {
      getDrawableCount: () => 1,
      getDrawableDynamicFlagIsVisible: () => visible,
      getDrawableOpacity: () => 1,
      getDrawableVertices: () => [-40, -40, 40, -40, 0, 40],
      getDrawableVertexIndices: () => [0, 1, 2]
    }
    return {
      modelKey: 'm',
      surface: {
        app: { screen: { width: 200, height: 100 } },
        bounds: { left: 0, top: 0, width: 100, height: 100 },
        model: {
          scale: { x: 1 },
          toLocal: ({ x, y }) => ({ x: x - left, y }),
          toModelPosition: ({ x, y }) => ({ x: x - left, y }),
          internalModel: { coreModel, originalWidth: 100, originalHeight: 100, pixelsPerUnit: 1 }
        }
      }
    }
  }
  const stage = {
    element: { getBoundingClientRect: () => ({ left: 10, top: 0, width: 100, height: 50 }) },
    actors: [actor(0, false), actor(14, true)]
  }
  const point = { x: 35, y: 25 }
  expect(actorAt(stage, point)).toBe(stage.actors[1])
  stage.actors[0] = actor(0, true)
  expect(actorAt(stage, point)).toBe(stage.actors[0])
  expect(actorAt(stage, { x: 108, y: 42 })).toBeUndefined()
})
