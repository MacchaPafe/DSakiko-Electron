import { afterEach, expect, test, vi } from 'vitest'
import { displayMessage } from '../../src/renderer/src/features/chat/message-display.js'
import { stageModelKey } from '../../src/renderer/src/performance/stage-layout.js'

vi.mock('pixi.js', () => ({ Application: class {}, RenderTexture: {}, Ticker: {} }))
const { StageSurface } = await import('../../src/renderer/src/performance/surface.js')
const { StageController } = await import('../../src/renderer/src/features/home/stage-controller.js')
const { createRuntimeAdapter } =
  await import('../../src/renderer/src/performance/live2d-adapter.js')

const surfaces = []
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.stop()
  vi.useRealTimers()
})

function fixture(startMotion) {
  const surface = new StageSurface({})
  surfaces.push(surface)
  let onFinish
  const unsubscribe = vi.fn()
  const adapter = {
    startMotion: vi.fn(() => startMotion(() => onFinish?.())),
    onceMotionFinish(callback) {
      onFinish = callback
      return unsubscribe
    },
    setSpeechActive() {},
    resetExpression() {},
    setMouthOpen() {},
    stopMotions() {}
  }
  surface.models.set('a', {
    adapter,
    forcePriority: 3,
    catalog: { motions: [{ id: 'IDLE:0', group: 'IDLE', index: 0 }] }
  })
  const guide = {
    slotId: 'a',
    text: '你好',
    audio: null,
    performance: { motion: 'auto', expression: 'auto' }
  }
  return { surface, adapter, guide, unsubscribe }
}

test('等待状态和零进度没有消息占位，台词与翻译逐字显示，历史完整保留', () => {
  const entry = { kind: 'character', text: '你好😀呀', translation: '欢迎见面' }
  expect(displayMessage(entry, { mode: 'pending', revealedCharacters: 0 }).visible).toBe(false)
  expect(displayMessage(entry, { mode: 'progress', revealedCharacters: 0 }).visible).toBe(false)
  expect(displayMessage(entry, { mode: 'progress', revealedCharacters: 3 })).toEqual({
    visible: true,
    text: '你好😀',
    translation: '欢迎见'
  })
  expect(displayMessage(entry, { mode: 'full', revealedCharacters: 0 }).text).toBe(entry.text)
  expect(displayMessage(entry).translation).toBe(entry.translation)
})

function dialogueStage() {
  let listener
  const getReplayMaterials = vi.fn()
  const stage = new StageController(
    {
      performance: {
        observe(_id, callback) {
          listener = callback
          return () => {}
        }
      },
      conversations: { getReplayMaterials }
    },
    () => {}
  )
  const modelPresentation = { model: { id: 'model' } }
  const adapter = {
    setMouthOpen() {},
    setSpeechActive() {},
    setWaitingFace: vi.fn(),
    startMotion: vi.fn().mockResolvedValue(true),
    isPlayingMotion: () => false,
    stopMotions: vi.fn(),
    setExpression: vi.fn().mockResolvedValue(true)
  }
  stage.actors[0].surface = {
    model: {},
    setIdle: vi.fn(),
    fit() {},
    motionGroups: { dialogue: [{ File: 'talk.motion3.json' }, { File: 'next.motion3.json' }] },
    adapter,
    destroy() {}
  }
  stage.actors[0].state.shownOutfitKey = stageModelKey(modelPresentation)
  const scene = { slots: [{ id: 'role', displayName: '祥子', presentation: modelPresentation }] }
  stage.player.follow('sequence')
  return {
    stage,
    report: (progress) => listener({ scene, ...progress }),
    adapter,
    getReplayMaterials
  }
}

test('单人舞台按松手坐标结算拖动，轻点和丢失捕获不补位移', () => {
  const { stage } = dialogueStage()
  const actor = stage.actors[0]
  actor.modelKey = actor.state.shownOutfitKey
  actor.surface.app = { ticker: { add: vi.fn() }, screen: { width: 560, height: 512 } }
  actor.surface.bounds = { left: 0, top: 0, width: 500, height: 500 }
  actor.surface.model.toLocal = (point) => point
  stage.mountActor = vi.fn()
  const gesture = vi.spyOn(stage.localMotions, 'idleGesture').mockImplementation(() => {})
  const element = Object.assign(new EventTarget(), {
    clientWidth: 560,
    clientHeight: 512,
    setPointerCapture: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 560, height: 512 })
  })
  function pointer(type, clientX, clientY, pointerId = 1) {
    element.dispatchEvent(
      Object.assign(new Event(type), { button: 0, pointerId, clientX, clientY })
    )
  }
  stage.mount(element)
  try {
    const initial = actor.layout()
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 200, 110)
    pointer('pointerup', 212, 108)
    pointer('lostpointercapture', 0, 0)
    expect(actor.layout()).toEqual({
      ...initial,
      offsetX: initial.offsetX + 224,
      offsetY: initial.offsetY + 16
    })
    expect(gesture).not.toHaveBeenCalled()

    pointer('pointerdown', 100, 100)
    pointer('pointermove', 110, 110)
    const lastMove = actor.layout()
    pointer('lostpointercapture', 0, 0)
    pointer('pointerup', 150, 150)
    expect(actor.layout()).toEqual(lastMove)

    pointer('pointerdown', 100, 100)
    pointer('pointerup', 102, 101)
    expect(actor.layout()).toEqual(lastMove)
    expect(gesture).toHaveBeenCalledTimes(1)

    // 临时镜头缩至一半时，相同屏幕距离对应两倍的画布位移。
    element.getBoundingClientRect = () => ({ left: -70, top: 0, width: 280, height: 256 })
    pointer('pointerdown', 100, 100)
    pointer('pointerup', 110, 100)
    expect(actor.layout().offsetX).toBe(lastMove.offsetX + 40)
    actor.applyLayout(lastMove)
    element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 560, height: 512 })
    // 极快的拖动可能直到抬起才跨过阈值。
    pointer('pointerdown', 100, 100)
    pointer('pointerup', 250, 250, 2)
    pointer('pointerup', 112, 100)
    expect(actor.layout()).toEqual({ ...lastMove, offsetX: lastMove.offsetX + 24 })
    expect(gesture).toHaveBeenCalledTimes(1)
  } finally {
    stage.dispose()
  }
})

test('舞台连续空闲十秒才降帧，交互和演出唤醒，录音与思考期间不降帧', () => {
  vi.useFakeTimers()
  const { stage, report } = dialogueStage()
  const surface = stage.actors[0].surface
  try {
    vi.advanceTimersByTime(9999)
    stage.tick()
    expect(surface.setIdle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    stage.tick()
    expect(surface.setIdle).toHaveBeenLastCalledWith(true)
    stage.wakeStage()
    expect(surface.setIdle).toHaveBeenLastCalledWith(false)
    stage.setRecording(true)
    vi.advanceTimersByTime(11000)
    stage.tick()
    expect(surface.setIdle).toHaveBeenCalledTimes(2)
    stage.setRecording(false)
    report({ activity: 'thinking' })
    vi.advanceTimersByTime(11000)
    stage.tick()
    expect(surface.setIdle).toHaveBeenCalledTimes(2)
    report({ activity: 'idle' })
    vi.advanceTimersByTime(11000)
    stage.tick()
    expect(surface.setIdle).toHaveBeenLastCalledWith(true)
    report({
      current: {
        guideId: 'new-line',
        elapsedMs: 0,
        durationMs: 18000,
        guide: { slotId: 'role', text: '你好', resolvedPerformance: {} }
      }
    })
    expect(surface.setIdle).toHaveBeenLastCalledWith(false)
    vi.advanceTimersByTime(12000)
    stage.tick()
    expect(surface.setIdle).toHaveBeenCalledTimes(4)
  } finally {
    stage.dispose()
  }
})

test('两个窗口独立登场、聆听与待机，句间保持和正式台词优先于本地动作', async () => {
  vi.useFakeTimers()
  const a = dialogueStage()
  const b = dialogueStage()
  const motion = (member) => ({ member, entry: { File: member } })
  const options = {
    entrance: [motion('join')],
    listening: [motion('nod')],
    idleGestures: [motion('wave')],
    idleMotion: motion('idle'),
    expression: null
  }
  const members = ['join', 'nod', 'wave', 'idle', 'line', 'think']
  const flush = () => vi.advanceTimersByTimeAsync(0)
  const played = (window) => window.adapter.startMotion.mock.calls.map(([, i]) => members[i])
  for (const window of [a, b]) {
    window.stage.client.performance.getLocalStageMotions = vi.fn().mockResolvedValue(options)
    Object.assign(window.stage.actors[0].surface, {
      motionGroups: { clips: members.map((File) => ({ File })) },
      setSingleIdle: vi.fn(),
      setVisible: vi.fn()
    })
    window.adapter.onceMotionFinish = (callback) => {
      window.finish = callback
      return vi.fn()
    }
  }
  try {
    const outfit = { model: { id: 'model' } }
    await a.stage.select('role', null, null, outfit)
    b.report({ activity: 'idle' })
    await flush()
    expect(played(a)).toContain('join')
    expect(played(b)).toContain('join')
    a.finish()
    b.finish()
    await flush()
    a.stage.setRecording(true)
    await flush()
    expect(played(a).at(-1)).toBe('nod')
    expect(played(b)).not.toContain('nod')
    const oldFinish = a.finish
    a.finish()
    await vi.advanceTimersByTimeAsync(30000)
    a.stage.tick()
    b.stage.tick()
    await flush()
    expect(played(a).filter((file) => file === 'nod')).toHaveLength(1)
    expect(played(a)).not.toContain('wave')
    expect(played(b).at(-1)).toBe('wave')

    await a.stage.select('role', 'chat', 'seq')
    for (const window of [a, b])
      window.report({
        activity: 'thinking',
        dialoguePhase: 'before-first-line',
        defaultPerformances: [{ slotId: 'role', resolvedPerformance: { motion: motion('think') } }]
      })
    await flush()
    for (const window of [a, b]) {
      expect(played(window).at(-1)).toBe('think')
      window.report({
        current: {
          guideId: 'shared',
          elapsedMs: 0,
          durationMs: 1000,
          guide: { slotId: 'role', text: '你好', resolvedPerformance: { motion: motion('line') } }
        }
      })
    }
    await flush()
    a.stage.setRecording(false)
    oldFinish()
    await flush()
    for (const window of [a, b]) {
      expect(played(window).at(-1)).toBe('line')
      window.report({ holdDialoguePose: true, dialoguePhase: 'playing' })
    }
    await vi.advanceTimersByTimeAsync(30000)
    for (const window of [a, b]) window.stage.tick()
    await flush()
    for (const window of [a, b]) {
      expect(played(window).at(-1)).toBe('line')
      window.report({ activity: 'idle', dialoguePhase: 'inactive' })
    }
    await flush()
    await a.stage.select('role', 'another-chat', 'other-sequence')
    a.report({ activity: 'idle' })
    await flush()
    expect(played(a).filter((file) => file === 'join')).toHaveLength(1)
    a.stage.setVisible(false)
    await vi.advanceTimersByTimeAsync(60000)
    a.stage.setVisible(true)
    await vi.advanceTimersByTimeAsync(24999)
    a.stage.tick()
    await flush()
    expect(played(a)).not.toContain('wave')
    await vi.advanceTimersByTimeAsync(1)
    a.stage.tick()
    await flush()
    expect(played(a).at(-1)).toBe('wave')
  } finally {
    a.stage.dispose()
    b.stage.dispose()
  }
})

test('聆听自然完成时沿用 SDK 已经启动的同一文件待机', async () => {
  const { stage, adapter, report } = dialogueStage()
  const actor = stage.actors[0]
  const idle = { member: 'talk.motion3.json', entry: { File: 'talk.motion3.json' } }
  stage.client.performance.getLocalStageMotions = async () => ({
    idleMotion: idle,
    expression: null,
    entrance: [],
    idleGestures: [],
    listening: [{ member: 'next.motion3.json' }]
  })
  actor.surface.setSingleIdle = () => {
    actor.surface.motionGroups.StageSingleIdle = [idle.entry]
  }
  let finish
  adapter.onceMotionFinish = (callback) => {
    finish = callback
    return () => {}
  }
  try {
    stage.setRecording(true)
    report({ activity: 'idle' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(adapter.startMotion.mock.calls.map(([group, index]) => [group, index])).toEqual([
      ['dialogue', 1]
    ])
    adapter.isPlayingMotion = (group) => group === 'StageSingleIdle'
    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(adapter.startMotion).toHaveBeenCalledOnce()
  } finally {
    stage.dispose()
  }
})

test('迟到的候选不能补播登场，模型切换后只有当前服装响应', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter } = dialogueStage()
  const waiting = new Map()
  stage.client.performance.getLocalStageMotions = ({ model }) =>
    new Promise((resolve) => waiting.set(model.id, resolve))
  const actor = stage.actors[0]
  actor.surface.setSingleIdle = vi.fn()
  actor.showModel = vi.fn().mockResolvedValue(true)
  adapter.onceMotionFinish = () => () => {}
  const choices = (member) => ({
    entrance: [{ member }],
    idleMotion: null,
    expression: null,
    idleGestures: [],
    listening: []
  })
  const next = { id: 'role', presentation: { model: { id: 'other' } } }
  try {
    report({ activity: 'idle' })
    report({
      transition: {
        guideId: 'mask',
        elapsedMs: 0,
        durationMs: 1000,
        guide: { slotId: 'role', resolvedPerformance: { motion: { member: 'next.motion3.json' } } }
      }
    })
    waiting.get('model')(choices('talk.motion3.json'))
    await vi.advanceTimersByTimeAsync(0)
    report({ activity: 'idle' })
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion.mock.calls.map(([, index]) => index)).toEqual([1])
    report({ scene: { slots: [next] } })
    waiting.get('other')(choices('talk.motion3.json'))
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion.mock.calls.map(([, index]) => index)).toEqual([1, 0])
  } finally {
    stage.dispose()
  }
})

test('回放正在展示的台词时，从头播放同一动作和表情', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter, getReplayMaterials } = dialogueStage()
  const guide = {
    slotId: 'role',
    text: 'またね。',
    audio: null,
    resolvedPerformance: {
      motion: { member: 'talk.motion3.json' },
      expression: { id: 'smile' }
    }
  }
  try {
    report({ current: { guideId: 'live', guide, elapsedMs: 500, durationMs: 800 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion).toHaveBeenCalledOnce()
    adapter.isPlayingMotion = (group, index) => group === 'dialogue' && index === 0
    await stage.replayLine('chat')
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.state).toMatchObject({ text: guide.text, replayingLine: true })
    expect(stage.subtitles.getSnapshot()).toBe(0)
    expect(getReplayMaterials).not.toHaveBeenCalled()
    expect(adapter.stopMotions).toHaveBeenCalledOnce()
    expect(adapter.startMotion).toHaveBeenCalledTimes(2)
    expect(adapter.startMotion).toHaveBeenLastCalledWith(
      'dialogue',
      0,
      3,
      null,
      true,
      expect.any(Function)
    )
    expect(adapter.setExpression).toHaveBeenCalledTimes(2)
    expect(adapter.setExpression).toHaveBeenLastCalledWith('smile', expect.any(Function))
  } finally {
    stage.dispose()
  }
})

test('离开后回到小剧场保持静音，主动回放时新朝向从下一句生效', async () => {
  vi.useFakeTimers()
  const { stage, report } = dialogueStage()
  const slots = [
    {
      id: 'role',
      presentation: { model: { id: 'model' } },
      supportsInward: true,
      layout: { direction: 'C' }
    }
  ]
  const guides = ['第一句', '第二句'].map((text) => ({
    slotId: 'role',
    text,
    audio: null,
    subtitleDurationMs: 100
  }))
  try {
    stage.player.suppressScript = true
    report({
      scene: { slots },
      current: { guideId: 'background', guide: guides[0], durationMs: 100 }
    })
    expect(stage.player.getSnapshot().progress.current).toBeNull()
    stage.player.replay({ scene: { slots }, guides })
    const before = () => stage.player.getSnapshot().progress
    expect(before().current.guide.text).toBe('第一句')
    const turned = [{ ...slots[0], layout: { direction: 'L' } }]
    stage.player.refreshReplay(async () => ({ scene: { slots: turned }, guides }))
    expect(before().scene.slots[0].layout.direction).toBe('C')
    await vi.advanceTimersByTimeAsync(101)
    expect(before().current.guide.text).toBe('第二句')
    expect(before().scene.slots[0].layout.direction).toBe('L')
  } finally {
    stage.dispose()
  }
})

test('舞台跳过过期动作，新句接管后旧请求失效，已开始的手势自然收尾', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter } = dialogueStage()
  let now = 0
  stage.player.now = () => now
  const first = { member: 'nested/talk.motion3.json', entry: { File: 'talk.motion3.json' } }
  const second = { member: 'nested/next.motion3.json', entry: { File: 'next.motion3.json' } }
  const guide = {
    slotId: 'role',
    text: '本句较长',
    audio: null,
    subtitleDurationMs: 10000,
    resolvedPerformance: {
      motion: first,
      motionCues: [
        { atMs: 0, durationMs: 6000, motion: first },
        { atMs: 9000, durationMs: 4000, motion: second }
      ],
      expression: null
    }
  }
  const motionIndices = () => adapter.startMotion.mock.calls.map(([, index]) => index)
  try {
    report({ current: { guideId: 'reconnected', guide, elapsedMs: 7000, durationMs: 13000 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(motionIndices()).toEqual([])
    now += 1999
    stage.tick()
    expect(motionIndices()).toEqual([])
    now += 1
    stage.tick()
    stage.tick()
    expect(motionIndices()).toEqual([1])
    const [, , , , , current] = adapter.startMotion.mock.lastCall
    expect(current()).toBe(true)
    report({ current: null })
    expect(current()).toBe(false)
    expect(adapter.stopMotions).not.toHaveBeenCalled()
    report({ current: { guideId: 'ended', guide, elapsedMs: 13000, durationMs: 13000 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(motionIndices()).toEqual([1])
  } finally {
    stage.dispose()
  }
})

test('单人相邻台词选中仍在播放的相同动作时延续手势并更新表情', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter } = dialogueStage()
  const motion = { member: 'talk.motion3.json' }
  const show = (id, expression) =>
    report({
      current: {
        guideId: id,
        elapsedMs: 0,
        durationMs: 1000,
        guide: {
          slotId: 'role',
          text: '你好',
          resolvedPerformance: {
            motion,
            motionCues: [{ atMs: 0, durationMs: 1000, motion }],
            expression: { id: expression }
          }
        }
      }
    })
  try {
    show('first', 'serious')
    await vi.advanceTimersByTimeAsync(0)
    report({ current: null, holdDialoguePose: true })
    await vi.advanceTimersByTimeAsync(300)
    adapter.isPlayingMotion = () => true
    show('second', 'smile')
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.stopMotions).not.toHaveBeenCalled()
    expect(adapter.startMotion).toHaveBeenCalledOnce()
    expect(adapter.setExpression).toHaveBeenLastCalledWith('smile', expect.any(Function))
  } finally {
    stage.dispose()
  }
})

test.each(['declined', 'rejected'])(
  'SDK 动作 %s 时不立即重试，文字计时仍能完成',
  async (outcome) => {
    vi.useFakeTimers()
    let attempts = 0
    const { surface, adapter, guide, unsubscribe } = fixture(() => {
      // 旧实现连续重试时有界挂起，避免回归测试本身也饿死事件循环。
      if (++attempts > 3) return new Promise(() => {})
      if (outcome === 'rejected') return Promise.reject(new Error('动作缺失'))
      return Promise.resolve(false)
    })
    const playing = surface.play(guide, null, 100)
    await vi.advanceTimersByTimeAsync(10)
    expect(adapter.startMotion).toHaveBeenCalledTimes(1)
    expect(surface.snapshot().current).toBe(guide)
    await vi.advanceTimersByTimeAsync(100)
    await playing
    expect(surface.snapshot().current).toBeNull()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  }
)

test('SDK 同步完成也让出事件循环，停止立即清理动作回调与计时器', async () => {
  vi.useFakeTimers()
  let attempts = 0
  const { surface, adapter, guide } = fixture((finish) => {
    if (++attempts > 5) return new Promise(() => {})
    finish()
    return Promise.resolve(true)
  })
  const playing = surface.play(guide, null, 10000)
  const inputEvent = vi.fn()
  setTimeout(inputEvent, 5)
  await vi.advanceTimersByTimeAsync(30)
  expect(inputEvent).toHaveBeenCalledOnce()
  expect(adapter.startMotion.mock.calls.length).toBeLessThanOrEqual(3)
  surface.stop()
  await playing
  expect(vi.getTimerCount()).toBe(0)
})

test('停止旧播放后可立刻回放，新播放不受旧动作的迟到结果影响', async () => {
  vi.useFakeTimers()
  const resolvers = []
  const { surface, guide, unsubscribe } = fixture(
    () => new Promise((resolve) => resolvers.push(resolve))
  )
  const first = surface.play(guide, null, 10000)
  await vi.advanceTimersByTimeAsync(1)
  surface.stop()
  await first
  const secondGuide = { ...guide, text: '下一句' }
  const second = surface.play(secondGuide, null, 10000)
  await vi.advanceTimersByTimeAsync(1)
  resolvers[0](false)
  await vi.advanceTimersByTimeAsync(1)
  expect(surface.snapshot().current).toBe(secondGuide)
  surface.stop()
  await second
  expect(unsubscribe).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

test.each(['v2', 'v3'])(
  '%s 在台词及空档阻止 SDK 自动待机和迟到的待机预约，整轮结束后恢复',
  (version) => {
    let allowed = true
    const state = {
      shouldRequestIdleMotion: () => true,
      start: vi.fn((motion) => Boolean(motion))
    }
    const sdkStart = state.start
    createRuntimeAdapter({ internalModel: { motionManager: { state } } }, version, () => allowed)
    expect(state.shouldRequestIdleMotion()).toBe(true)
    allowed = false
    expect(state.shouldRequestIdleMotion()).toBe(false)
    expect(state.start({}, 'idle', 0, 1)).toBe(false)
    expect(sdkStart).toHaveBeenCalledWith(null, 'idle', 0, 1)
    expect(state.start({}, 'talk', 0, 3)).toBe(true)
    allowed = true
    expect(state.shouldRequestIdleMotion()).toBe(true)
    expect(state.start({}, 'idle', 0, 1)).toBe(true)
  }
)

test('剧情手动等待超过 300ms 才收拢脸部，下一句加载完成时恢复演出', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter, getReplayMaterials } = dialogueStage()
  stage.player.now = () => Date.now()
  const scene = { slots: [{ id: 'role', presentation: { model: { id: 'model' } } }] }
  const guides = ['第一句', '第二句'].map((text) => ({
    slotId: 'role',
    text,
    subtitleDurationMs: 100,
    resolvedPerformance: { motion: { member: 'talk.motion3.json' }, expression: { id: 'smile' } }
  }))
  const materials = { scene, guides }
  getReplayMaterials.mockResolvedValue(materials)
  const onStop = vi.fn()
  try {
    report({ current: null })
    stage.player.setStoryCaptions(true)
    stage.player.setReplayAuto(false)
    await stage.replayTurn('chat', 'turn', onStop)
    await vi.advanceTimersByTimeAsync(399)
    stage.tick()
    expect(stage.state.waiting).toBe(true)
    expect(adapter.setWaitingFace).toHaveBeenLastCalledWith(false)
    await vi.advanceTimersByTimeAsync(1)
    stage.tick()
    expect(adapter.setWaitingFace).toHaveBeenLastCalledWith(true)
    expect(adapter.stopMotions).not.toHaveBeenCalled()
    expect(adapter.setExpression).toHaveBeenLastCalledWith('smile', expect.any(Function))

    const refresh = Promise.withResolvers()
    stage.player.refreshReplay(() => refresh.promise)
    stage.player.advanceReplay()
    stage.tick()
    expect(adapter.setWaitingFace).toHaveBeenLastCalledWith(true)
    refresh.resolve(materials)
    await vi.advanceTimersByTimeAsync(0)
    stage.tick()
    expect(stage.state.text).toBe('第二句')
    expect(adapter.setWaitingFace).toHaveBeenLastCalledWith(false)
    stage.stopReplay()
    await vi.advanceTimersByTimeAsync(100)
    expect(adapter.stopMotions).toHaveBeenCalledOnce()
    expect(onStop).toHaveBeenCalledOnce()
    expect(stage.player.getSnapshot().mode).toBe('live')
  } finally {
    stage.dispose()
  }
})

test.each([
  ['v2', 'PARAM_MOUTH_OPEN_Y', 'PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN'],
  ['v3', 'ParamMouthOpenY', 'ParamEyeLOpen', 'ParamEyeROpen']
])('%s 句间强制闭嘴并按原有眼型眨眼，恢复后释放脸部覆盖', (version, mouth, left, right) => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  const parameters = new Map([
    [mouth, 0.6],
    [left, 0.8],
    [right, 0.4]
  ])
  const read = (id) => parameters.get(id)
  const write = (id, value) => parameters.set(id, value)
  const coreModel = {
    getParamFloat: read,
    setParamFloat: write,
    getParameterValueById: read,
    setParameterValueById: write
  }
  const eyeBlink = {}
  const internalModel = { coreModel, eyeBlink }
  const adapter = createRuntimeAdapter({ internalModel }, version)
  try {
    adapter.setSpeechActive(false)
    adapter.setWaitingFace(true)
    expect(read(mouth)).toBe(0)
    expect(internalModel.eyeBlink).toBeNull()
    vi.advanceTimersByTime(945)
    adapter.applyParameterOverrides()
    expect(read(left)).toBeCloseTo(0.4)
    expect(read(right)).toBeCloseTo(0.2)

    adapter.setWaitingFace(false)
    expect(internalModel.eyeBlink).toBe(eyeBlink)
    write(left, 0.8)
    write(right, 0.4)
    adapter.setSpeechActive(true)
    adapter.setMouthOpen(0.5)
    adapter.applyParameterOverrides()
    expect(read(left)).toBe(0.8)
    expect(read(right)).toBe(0.4)
    expect(read(mouth)).toBe(0.5)
  } finally {
    random.mockRestore()
  }
})

test('小剧场实时换人和自动、手动回放的句间均保留演员表情和手势', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter } = dialogueStage()
  const first = stage.actors[0]
  const second = stage.createActor()
  const other = {
    ...adapter,
    startMotion: vi.fn().mockResolvedValue(true),
    setExpression: vi.fn().mockResolvedValue(true)
  }
  second.surface = { ...first.surface, adapter: other }
  second.state.shownOutfitKey = first.state.shownOutfitKey
  stage.dual = true
  stage.actors.push(second)
  const slots = ['role', 'other'].map((id) => ({ id, presentation: { model: { id: 'model' } } }))
  const scene = { slots }
  const talk = { motion: { member: 'talk.motion3.json' }, expression: { id: 'worried' } }
  const idle = { motion: { member: 'next.motion3.json' }, expression: { id: 'neutral' } }
  const guides = slots.map(({ id }) => ({
    slotId: id,
    text: '好',
    resolvedPerformance: talk,
    subtitleDurationMs: 100,
    pauseBeforeMs: 300
  }))
  const defaultPerformances = slots.map(({ id }) => ({ slotId: id, resolvedPerformance: idle }))
  const materials = { scene, defaultPerformances, guides }
  const line = (index) => ({
    guideId: String(index),
    guide: guides[index],
    elapsedMs: 0,
    durationMs: 100
  })
  try {
    report({ scene, defaultPerformances, current: line(0), holdDialoguePose: true })
    await vi.advanceTimersByTimeAsync(0)
    report({ scene, defaultPerformances, current: null, holdDialoguePose: true })
    await vi.advanceTimersByTimeAsync(300)
    report({ scene, defaultPerformances, current: line(1), holdDialoguePose: true })
    await vi.advanceTimersByTimeAsync(0)
    for (const actor of [first, second]) expect(actor.surface.holdDialoguePose).toBe(true)
    for (const performer of [adapter, other]) {
      expect(performer.startMotion).toHaveBeenCalledTimes(1)
      expect(performer.setExpression.mock.calls.map(([id]) => id)).toEqual(['worried'])
    }
    report({ scene, defaultPerformances, current: null, holdDialoguePose: false })
    await vi.advanceTimersByTimeAsync(0)
    for (const performer of [adapter, other])
      expect(performer.setExpression).toHaveBeenLastCalledWith('neutral', expect.any(Function))
    for (const automatic of [true, false]) {
      stage.player.setReplayAuto(automatic)
      stage.player.replay(materials)
      await vi.advanceTimersByTimeAsync(100)
      expect(first.surface.holdDialoguePose).toBe(true)
      expect(adapter.setExpression).toHaveBeenLastCalledWith('worried', expect.any(Function))
      if (!automatic) stage.player.advanceReplay()
      await vi.advanceTimersByTimeAsync(automatic ? 300 : 0)
      expect(adapter.setExpression).toHaveBeenLastCalledWith('worried', expect.any(Function))
      expect(other.setExpression).toHaveBeenLastCalledWith('worried', expect.any(Function))
      await vi.advanceTimersByTimeAsync(100)
      expect(first.surface.holdDialoguePose).toBe(false)
    }
  } finally {
    stage.dispose()
  }
})

test('V3 按各自的资源时间交叉淡出，转身覆盖时长只用于当次播放', async () => {
  const queue = {
    _motions: [],
    stopAllMotions: vi.fn(),
    startMotion: vi.fn((motion) => {
      for (const existing of queue._motions) {
        existing._fadeOutSeconds = existing._motion.getFadeOutTime()
        existing._triggered = true
      }
      const entry = {
        _motion: motion,
        _fadeOutSeconds: 0,
        _triggered: false,
        release: vi.fn(),
        isTriggeredFadeOut: () => entry._triggered,
        setFadeOut: vi.fn((seconds) => {
          entry._fadeOutSeconds = seconds
          entry._triggered = true
        })
      }
      queue._motions.push(entry)
      return entry
    })
  }
  const motionManager = {
    queueManager: queue,
    createMotion: () => ({
      setFadeInTime: vi.fn(),
      setFadeOutTime(seconds) {
        this.fadeOut = seconds
      },
      getFadeOutTime() {
        return this.fadeOut
      }
    })
  }
  const motions = []
  motionManager.loadMotion = async (_, index) => motions[index]
  const model = {
    internalModel: { on: vi.fn(), off: vi.fn(), motionManager },
    motion: (_, index) => motionManager._startMotion(motions[index]),
    destroy: vi.fn()
  }
  const adapter = createRuntimeAdapter(model, 'v3')
  const idleMotion = motionManager.createMotion({}, 'idle', {})
  const turnMotion = motionManager.createMotion(
    { Meta: { FadeInTime: 0.3, FadeOutTime: 1.2 } },
    'talk',
    { FadeInTime: 0, FadeOutTime: -1 }
  )
  motions.push(idleMotion, turnMotion)

  const idleEntry = motionManager._startMotion(idleMotion)
  expect(idleMotion.setFadeInTime).toHaveBeenLastCalledWith(1)
  expect(idleMotion.getFadeOutTime()).toBe(1)
  await adapter.startMotion('talk', 1, 3, 800)

  expect(queue.stopAllMotions).not.toHaveBeenCalled()
  expect(queue._motions).toHaveLength(2)
  expect(idleEntry.setFadeOut).toHaveBeenCalledWith(0.8)
  expect(idleMotion.getFadeOutTime()).toBe(0.8)
  expect(turnMotion.setFadeInTime).toHaveBeenLastCalledWith(0.8)

  const firstTurnEntry = queue._motions[1]
  const ordinaryTurn = await adapter.startMotion('talk', 1, 3)
  expect(firstTurnEntry.release).toHaveBeenCalledOnce()
  expect(queue._motions.filter((entry) => entry._motion === turnMotion)).toHaveLength(1)
  expect(turnMotion.setFadeInTime).toHaveBeenLastCalledWith(0)
  motionManager._startMotion(idleMotion)
  expect(idleMotion.getFadeOutTime()).toBe(1)
  expect(ordinaryTurn._fadeOutSeconds).toBe(1.2)
})

test('V2 按毫秒读取模型淡入淡出，缺省为一秒', () => {
  const motionManager = {
    createMotion: () => ({ setFadeIn: vi.fn(), setFadeOut: vi.fn() }),
    _startMotion: vi.fn()
  }
  const model = { internalModel: { motionManager } }
  createRuntimeAdapter(model, 'v2')
  const motion = motionManager.createMotion(null, 'talk', { fade_out: 0 })
  motionManager._startMotion(motion)
  expect(motion.setFadeIn).toHaveBeenCalledWith(1000)
  expect(motion.setFadeOut).toHaveBeenCalledWith(0)
})

test('小剧场切换朝向时使用 800ms 过渡，同向台词使用资源时长', async () => {
  const { stage, adapter } = dialogueStage()
  const actor = stage.actors[0]
  actor.layoutScope = 'theatre-scope'
  actor.surface.motionGroups = {
    dialogue: [
      { File: 'talk.motion3.json' },
      { File: 'mtn_idle01_C.motion3.json' },
      { File: 'mtn_idle01_L.motion3.json' }
    ]
  }
  const presentation = { model: { id: 'model' } }
  const slotC = { id: 'role', presentation, layout: { direction: 'C' } }
  const slotL = { id: 'role', presentation, layout: { direction: 'L' } }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  try {
    actor.present(
      slotC,
      { motion: { entry: { File: 'talk.motion3.json' } }, expression: null },
      'g1',
      false,
      null
    )
    await flush()
    expect(adapter.startMotion).toHaveBeenLastCalledWith(
      'dialogue',
      0,
      3,
      null,
      true,
      expect.any(Function)
    )

    actor.present(
      slotL,
      { motion: { entry: { File: 'mtn_idle01_L.motion3.json' } }, expression: null },
      'g2',
      false,
      null
    )
    await flush()
    expect(adapter.startMotion).toHaveBeenLastCalledWith(
      'dialogue',
      2,
      3,
      800,
      true,
      expect.any(Function)
    )

    actor.present(
      slotL,
      { motion: { entry: { File: 'talk.motion3.json' } }, expression: null },
      'g3',
      false,
      null
    )
    await flush()
    expect(adapter.startMotion).toHaveBeenLastCalledWith(
      'dialogue',
      0,
      3,
      null,
      true,
      expect.any(Function)
    )

    actor.present(
      slotL,
      { motion: { entry: { File: 'mtn_idle01_L.motion3.json' } }, expression: null },
      null,
      false,
      null
    )
    await flush()
    expect(adapter.startMotion).toHaveBeenLastCalledWith(
      'dialogue',
      2,
      3,
      800,
      true,
      expect.any(Function)
    )
  } finally {
    stage.dispose()
  }
})

test('思考重播同时等待 SDK 播完和启动后十五秒，台词接管后旧回调失效', async () => {
  vi.useFakeTimers()
  const { stage, report, adapter } = dialogueStage()
  const motion = { member: 'talk.motion3.json' }
  const plan = { motion, thinkingMotions: [motion], idleMotion: null }
  const waiting = {
    current: null,
    defaultPerformances: [{ slotId: 'role', resolvedPerformance: plan }]
  }
  stage.actors[0].surface.setSingleIdle = vi.fn()
  let finish
  const unsubscribe = vi.fn()
  adapter.onceMotionFinish = (callback) => {
    finish = callback
    return unsubscribe
  }
  try {
    report(waiting)
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(14999)
    report(waiting)
    stage.tick()
    expect(adapter.startMotion).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    stage.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(21000)
    stage.tick()
    expect(adapter.startMotion).toHaveBeenCalledTimes(2)
    finish()
    stage.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(adapter.startMotion).toHaveBeenCalledTimes(3)
    const oldFinish = finish
    report({
      current: {
        guideId: 'reply',
        guide: {
          slotId: 'role',
          text: '你好',
          audio: null,
          resolvedPerformance: { motion: { member: 'next.motion3.json' } }
        },
        elapsedMs: 0,
        durationMs: 20000
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(unsubscribe).toHaveBeenCalledOnce()
    oldFinish()
    await vi.advanceTimersByTimeAsync(16000)
    stage.tick()
    expect(adapter.startMotion.mock.calls.map(([, index]) => index)).toEqual([0, 0, 0, 1])
  } finally {
    stage.dispose()
  }
})
