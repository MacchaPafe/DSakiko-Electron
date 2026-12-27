import { ModelCatalogCache } from '../../src/backend/characters/model-catalog-cache.js'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {
  buildModelCatalog,
  readMotionDurationMs,
  resolveModelCatalog
} from '../../src/backend/characters/model-catalog.js'
import { localStageMotions, resolvePerformance } from '../../src/backend/performance/selection.js'
import { Performance } from '../../src/backend/performance/interface.js'
import { MediaAssets } from '../../src/backend/resources/interface.js'

const cleanups = []
test('窗口候选保留正面安全动作，排除基础待机重复、状态目标和副作用表情', () => {
  const ids = ['join', 'idle', 'change', 'toggle', 'mtn_maskoff01', 'side']
  const motions = Object.fromEntries(
    ids.map((id) => [id, { variants: { [id === 'side' ? 'L' : 'C']: { member: id } } }])
  )
  const options = localStageMotions({
    groups: {
      change_character_C: ids,
      IDLE_C: ['idle'],
      idle_motion: ['idle'],
      talking_motion: ['join']
    },
    motions,
    states: { mask: { on: { motion: 'change' } } },
    stateEffects: { motions: { toggle: [{}] }, expressions: { exp_idle01: [{}] } },
    expressions: { exp_idle01: { member: 'unsafe' }, exp_idle02: { member: 'neutral' } }
  })
  expect(options.entrance.map((motion) => motion.id)).toEqual(['join', 'idle'])
  expect(options.idleMotion.id).toBe('idle')
  expect(options.idleGestures).toEqual([])
  expect(options.listening[0].id).toBe('join')
  expect(options.expression.id).toBe('exp_idle02')
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const data = {
  FileReferences: {
    Motions: {
      happiness: [{ File: 'mtn_nod_C.motion3.json' }],
      talking_motion: [{ File: 'mtn_nod_C.motion3.json' }]
    },
    Expressions: [
      { Name: 'exp_smile01', File: 'smile.exp3.json' },
      { Name: 'exp_idle01', File: 'idle.exp3.json' }
    ]
  },
  DSakiko: {
    MotionAssets: [
      { File: 'mtn_nod_C.motion3.json', FadeInTime: 0.4 },
      { File: 'mtn_nod_L.motion3.json' },
      { File: 'mtn_secret_C.motion3.json' }
    ]
  }
}
async function catalog() {
  return buildModelCatalog(
    data,
    { motions: { mtn_nod: '已有的点头标注' }, expressions: { exp_smile01: '已有的微笑标注' } },
    {},
    async (file) => file
  )
}

test('读取 Python 字符串标注、共享系列、bindings、完整索引和有效组合', async () => {
  const result = await buildModelCatalog(
    data,
    {
      series: 'sample',
      bindings: { 'mtn_secret_C.motion3.json': 'special' },
      motions: { mtn_nod: '已有的点头标注' },
      presets: [
        { motion: 'mtn_nod', expression: 'exp_smile01' },
        { motion: 'missing', expression: 'exp_smile01' }
      ]
    },
    {
      series: {
        sample: { motions: { special: '共享标注' }, expressions: { exp_smile01: '共享微笑' } }
      }
    },
    async (file) => file
  )
  expect(result.version).toBe('v3')
  expect(result.motions.mtn_nod.description).toBe('已有的点头标注')
  expect(result.motions.mtn_nod.variants).toHaveProperty('L')
  expect(result.motions.special.description).toBe('共享标注')
  expect(result.expressions.exp_smile01.description).toBe('共享微笑')
  expect(result.groups.happiness).toEqual(['mtn_nod'])
  expect(result.presets).toHaveLength(1)
  expect(result.motions.mtn_nod.variants.C.entry.FadeInTime).toBe(0.4)
})

test('逻辑 ID 冲突与方向回退；不存在的成员不会成为候选', async () => {
  const result = await buildModelCatalog(
    {
      FileReferences: {
        Motions: {
          happiness: [
            { File: 'a/nod_C.motion3.json' },
            { File: 'b/nod_C.motion3.json' },
            { File: 'missing.motion3.json' }
          ]
        }
      }
    },
    {},
    {},
    async (file) => (file.startsWith('missing') ? null : file)
  )
  expect(Object.keys(result.motions)).toHaveLength(2)
  expect(Object.keys(result.motions).every((id) => /^[a-f0-9]{8}_nod$/u.test(id))).toBe(true)
  const value = await catalog()
  expect(
    resolvePerformance(value, { motion: 'mtn_nod', expression: 'missing' }, 'happiness', {
      direction: 'L'
    })
  ).toMatchObject({
    motion: { member: 'mtn_nod_L.motion3.json' },
    expression: { id: 'exp_smile01' },
    fallbackReasons: ['expression_unavailable']
  })
  expect(
    resolvePerformance(value, { motion: 'missing', expression: 'exp_idle01' }, 'happiness', {
      direction: 'R'
    })
  ).toMatchObject({
    motion: { member: 'mtn_nod_C.motion3.json' },
    expression: { id: 'exp_idle01' },
    fallbackReasons: ['motion_unavailable']
  })
})

test('面对面回放缺方向的历史动作时，依次采用同情绪、待机或空动作', async () => {
  const base = await catalog()
  const other = { variants: { R: { member: 'smile_R.motion3.json' } } }
  const idle = { variants: { R: { member: 'idle_R.motion3.json' } } }
  base.motions.smile = other
  base.motions.idle = idle
  base.groups.happiness.push('smile')
  base.groups.idle_motion = ['idle']
  const selection = { motion: 'mtn_nod', expression: 'exp_idle01' }
  const resolve = () =>
    resolvePerformance(base, selection, 'happiness', { direction: 'R', theatre: true })
  expect(resolve().motion.member).toBe('smile_R.motion3.json')
  delete base.motions.smile
  expect(resolve().motion.member).toBe('idle_R.motion3.json')
  delete base.motions.idle
  expect(resolve()).toMatchObject({ motion: null, expression: { id: 'exp_idle01' } })
  expect(selection.motion).toBe('mtn_nod')
})

test('v2 忽略显式 v3 选择；v3 接受旧 v2 情绪；活动使用动作组', async () => {
  const v2 = await buildModelCatalog(
    {
      motions: { happiness: [{ file: 'smile.mtn' }], talking_motion: [{ file: 'nod.mtn' }] },
      expressions: [{ name: 'smile', file: 'smile.exp.json' }]
    },
    {},
    {},
    async (file) => file
  )
  const selection = { motion: 'mtn_nod', expression: 'exp_smile01' }
  expect(resolvePerformance(v2, selection, 'happiness')).toMatchObject({
    version: 'v2',
    motion: { member: 'smile.mtn' },
    expression: null
  })
  expect(selection).toEqual({ motion: 'mtn_nod', expression: 'exp_smile01' })
  expect(resolvePerformance(v2, selection, null, { activity: 'voice-input' }).motion.member).toBe(
    'nod.mtn'
  )
  const v3 = await catalog()
  expect(resolvePerformance(v3, null, 'label_0')).toMatchObject({
    motion: { id: 'mtn_nod' },
    expression: { id: 'exp_smile01' }
  })
  expect(resolvePerformance(v3, selection, null, { activity: 'voice-input' }).group).toBe(
    'talking_motion'
  )
})

test('实时、换模型和回放使用同一解析规则，不改写原始材料', async () => {
  const v3 = await catalog()
  const v2 = await buildModelCatalog(
    { motions: { happiness: [{ file: 'smile.mtn' }] } },
    {},
    {},
    async (file) => file
  )
  const performance = new Performance({
    resolveModel: async (presentation) => (presentation.model.id === 'v3' ? v3 : v2)
  })
  cleanups.push(() => performance.close())
  const scene = {
    background: null,
    slots: [
      {
        id: 'actor',
        displayName: '角色',
        presentation: { model: { id: 'v3' }, mapping: null },
        layout: { x: 0, y: 0, scale: 1, facing: 'left' }
      }
    ]
  }
  const guide = {
    slotId: 'actor',
    text: 'hello',
    translation: null,
    emotion: 'happiness',
    performance: { motion: 'mtn_nod', expression: 'exp_idle01' },
    audio: null,
    ready: true
  }
  const sequenceId = await performance.createSequence(scene)
  await performance.appendGuides(sequenceId, [guide])
  expect(
    (await performance.getProgress(sequenceId)).current.guide.resolvedPerformance.expression.id
  ).toBe('exp_idle01')
  scene.slots[0].presentation.model.id = 'v2'
  await performance.setScene(sequenceId, scene)
  const live = (await performance.getProgress(sequenceId)).current.guide
  expect(live.resolvedPerformance.expression).toBeNull()
  expect(live.performance).toEqual(guide.performance)
  expect((await performance.resolveGuides(scene, [guide]))[0]).toEqual(live)
  await performance.setActivity(sequenceId, 'thinking')
  expect(
    (await performance.getProgress(sequenceId)).defaultPerformances[0].resolvedPerformance.group
  ).toBe('text_generating')
})

test('V2 时长按最长曲线与帧率计算，控制行不计入动作', () => {
  expect(
    readMotionDurationMs(
      '# motion\r\n$fps=20\r\n$fadein=1000\r\nPARAM_X=0,1,2\r\nVISIBLE:Y=0 1 0 1',
      false
    )
  ).toBe(200)
  expect(readMotionDurationMs('PARAM_X=0,1', false)).toBe(66)
  expect(readMotionDurationMs('$fps=30', false)).toBeNull()
  expect(readMotionDurationMs('invalid JSON', true)).toBeNull()
})

test('真实资源包自动发现相邻及角色共享标注，阻止越界成员', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'model-catalog-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const folder = path.join(directory, 'source')
  await mkdir(path.join(folder, 'live2D_model'), { recursive: true })
  const files = {
    'performance.shared.json': { series: { sample: { expressions: { exp_smile01: '共享微笑' } } } },
    'live2D_model/model.model3.json': {
      ...data,
      DSakiko: {
        MotionAssets: [...data.DSakiko.MotionAssets, { File: '../../outside.motion3.json' }]
      }
    },
    'live2D_model/model.model3.performance.json': {
      series: 'sample',
      motions: { mtn_nod: '原文件标注' }
    },
    'live2D_model/mtn_nod_C.motion3.json': { Meta: { Duration: 2.967, Loop: true } },
    'live2D_model/mtn_nod_L.motion3.json': {},
    'live2D_model/mtn_secret_C.motion3.json': {},
    'live2D_model/smile.exp3.json': {},
    'live2D_model/idle.exp3.json': {}
  }
  for (const [name, contents] of Object.entries(files))
    await writeFile(path.join(folder, name), JSON.stringify(contents))
  const assets = new MediaAssets({
    appDataRoot: path.join(directory, 'app'),
    resourceLibraryRoot: path.join(directory, 'library'),
    cacheRoot: path.join(directory, 'cache')
  })
  const imported = await assets.importAsset(
    { kind: 'local-directory', path: folder, entry: 'live2D_model/model.model3.json' },
    'source',
    'live2d'
  )
  const indexDir = path.join(directory, 'cache', 'live2d-motion-groups', 'v1')
  const indices = await readdir(indexDir)
  expect(indices).toHaveLength(1)
  const original = JSON.stringify(files['live2D_model/model.model3.json'])
  expect(await readFile(path.join(folder, 'live2D_model/model.model3.json'), 'utf8')).toBe(original)
  expect(Buffer.from(await assets.read(imported.asset)).toString()).toBe(original)
  await rm(path.join(indexDir, indices[0]))
  const result = await resolveModelCatalog(assets, { model: imported.asset, mapping: null })
  expect(await readdir(indexDir)).toEqual(indices)
  expect(result.motions.mtn_nod.description).toBe('原文件标注')
  expect(result.expressions.exp_smile01.description).toBe('共享微笑')
  expect(result.motions.mtn_nod.variants.C.member).toBe('live2D_model/mtn_nod_C.motion3.json')
  expect(result.motions).not.toHaveProperty('outside')
  const cache = new Map()
  const timed = await resolveModelCatalog(assets, { model: imported.asset, mapping: null }, cache)
  expect(timed.motions.mtn_nod.variants.C.durationMs).toBe(2967)
  expect(timed.motions.mtn_nod.variants.L.durationMs).toBeUndefined()
  expect(cache.size).toBe(3)
})

test('V3 为各朝向补全标准组，按可用成员选择思考动作，保留作者分组与原始索引', async () => {
  const files = [
    'angry01_C',
    'thinking01_C',
    'thinking02_C',
    'thinking03_L',
    'check01_L',
    'nod01_R',
    'idle01_C',
    'custom_C'
  ]
  const raw = {
    FileReferences: {
      Motions: { Default: files.map((name) => ({ File: 'mtn_' + name + '.motion3.json' })) }
    }
  }
  const original = structuredClone(raw)
  const config = { stateEffects: { motions: { mtn_thinking03: [{ state: 'mask' }] } } }
  const locate = async (file) => (file.endsWith('thinking02_C.motion3.json') ? null : file)
  const auto = await buildModelCatalog(raw, config, {}, locate)
  const thinking = (catalog, direction) =>
    resolvePerformance(catalog, null, null, { activity: 'thinking', direction })
  expect(thinking(auto, 'C').thinkingMotions.map((item) => item.id)).toEqual(['mtn_thinking01'])
  expect(thinking(auto, 'L').motion.id).toBe('mtn_check01')
  expect(thinking(auto, 'R').motion.id).toBe('mtn_nod01')
  expect(auto.groups.anger).toEqual(['mtn_angry01'])
  expect(auto.groups.Default).toContain('mtn_custom')
  expect(raw).toEqual(original)
  raw.FileReferences.Motions.text_generating = [{ File: 'mtn_custom_C.motion3.json' }]
  const manual = await buildModelCatalog(raw, config, {}, locate)
  expect(thinking(manual, 'C').motion.id).toBe('mtn_custom')
  expect(manual.groups).not.toHaveProperty('text_generating_C')
})

test.each([true, false])(
  '没有思考候选时生成与待机共用同一份计划，基础待机存在=%s',
  async (withIdle) => {
    const names = ['mtn_serious01_C', 'mtn_thinking01_R', 'mtn_maskoff_C']
    if (withIdle) names.push('mtn_idle01_C')
    const raw = {
      FileReferences: {
        Motions: { Default: names.map((name) => ({ File: name + '.motion3.json' })) }
      }
    }
    const catalog = await buildModelCatalog(raw, {}, {}, async (file) => file)
    const plan = resolvePerformance(catalog, null, null, { activity: 'thinking' })
    expect(plan).toEqual(resolvePerformance(catalog, null, null, { activity: 'idle' }))
    expect(plan.motion?.id ?? null).toBe(withIdle ? 'mtn_idle01' : null)
    expect(plan.thinkingMotions).toBeUndefined()
  }
)

test('目录按模型、标注和计时模式复用，合并并发加载且不妨碍回收', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'catalog-cache-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const assets = new MediaAssets({
    appDataRoot: path.join(directory, 'app'),
    resourceLibraryRoot: path.join(directory, 'library'),
    cacheRoot: path.join(directory, 'cache')
  })
  const source = {
    kind: 'bytes',
    name: 'model.json',
    mediaType: 'application/json',
    bytes: Buffer.from('{}')
  }
  const { asset: model } = await assets.importAsset(source, 'role', 'live2d')
  const { asset: mapping } = await assets.importAsset(source, 'role', 'model')
  let loads = 0
  const cache = new ModelCatalogCache(assets, 2, async (_assets, _presentation, times) => {
    loads++
    return { timed: !!times, problems: [], motions: { test: {} } }
  })
  const [a, b] = await Promise.all([cache.get({ model }), cache.get({ model })])
  expect(loads).toBe(1)
  a.motions.test.changed = true
  expect(b.motions.test).toEqual({})
  expect((await cache.get({ model })).motions.test).toEqual({})
  expect((await cache.get({ model }, true)).timed).toBe(true)
  expect((await cache.get({ model })).timed).toBe(false)
  await cache.get({ model, mapping })
  expect(loads).toBe(3)
  await cache.get({ model }, true)
  expect(loads).toBe(4)
  await assets.releaseOwner('role')
  await assets.collectUnused()
  expect(cache.entries.size).toBe(0)
  await expect(cache.get({ model })).rejects.toHaveProperty('problem.code', 'asset_missing')
  cache.close()
})

test('目录失败或有缺失成员时允许重试，失效中的旧加载不能覆盖新结果', async () => {
  let resolveLate
  let count = 0
  const assets = {
    collector: { observeUnavailable: () => () => {} },
    state: async () => ({ assets: {}, locations: {} }),
    using: async (_, fn) => fn()
  }
  const cache = new ModelCatalogCache(assets, 2, async () => {
    count++
    if (count === 1) throw Error('offline')
    if (count === 2) return { problems: [{ code: 'asset_unavailable' }] }
    if (count === 3)
      return new Promise((resolve) => {
        resolveLate = resolve
      })
    return { problems: [], source: 'new' }
  })
  const p = { model: { id: 'model' } }
  await expect(cache.get(p)).rejects.toThrow('offline')
  expect((await cache.get(p)).problems).toHaveLength(1)
  const late = cache.get(p)
  await expect.poll(() => typeof resolveLate).toBe('function')
  cache.invalidate('model')
  await cache.get(p)
  resolveLate({ problems: [], source: 'old' })
  await expect(late).rejects.toHaveProperty('problem.code', 'asset_unavailable')
  expect((await cache.get(p)).source).toBe('new')
  expect(count).toBe(4)
  cache.close()
})

test('旧动作和表情分别寻找编号变体，缺失情绪时不误用笑容或状态资源', () => {
  const motion = (id) => ({ variants: { C: { member: id + '.motion3.json' } } })
  const value = {
    version: 'v3',
    motions: {
      mtn_nod01: motion('nod'),
      mtn_smile01: motion('smile'),
      mtn_mask_on: motion('mask_on')
    },
    expressions: {
      exp_pale01: { member: 'pale' },
      exp_smile01: { member: 'smile' },
      exp_pale02: { member: 'state' }
    },
    groups: { happiness: ['mtn_smile01'], idle_motion: ['mtn_mask_on'] },
    stateEffects: { expressions: { exp_pale02: ['mask'] } }
  }
  const selection = { motion: 'mtn_nod02', expression: 'exp_pale03' }
  expect(resolvePerformance(value, selection, 'happiness', { replay: true })).toMatchObject({
    motion: { id: 'mtn_nod01' },
    expression: { id: 'exp_pale01' },
    fallbackReasons: ['motion_unavailable', 'expression_unavailable']
  })
  delete value.expressions.exp_pale01
  expect(resolvePerformance(value, selection, null, { replay: true })).toMatchObject({
    motion: { id: 'mtn_nod01' },
    expression: null
  })
  expect(resolvePerformance(value, null, null, { replay: true })).toMatchObject({
    motion: null,
    expression: null
  })
  expect(resolvePerformance(value, null, null).motion.id).toBe('mtn_smile01')
  expect(selection).toEqual({ motion: 'mtn_nod02', expression: 'exp_pale03' })
})

test.each(['v2', 'v3'])(
  '平静台词按角色避开上次动作，缺少轻动作时自然待机，兼容旧标签 %s',
  async (version) => {
    const motions = Object.fromEntries(
      ['sing', 'mtn_nod01', 'maskoff', 'idle', 'custom', 'dance'].map((id) => [
        id,
        {
          variants: { C: { member: id + '.mtn', durationMs: 1000 } }
        }
      ])
    )
    const catalog = {
      version,
      motions,
      groups: { talking_motion: ['sing'], idle_motion: ['idle'], neutral: ['maskoff', 'custom'] },
      expressions: { exp_idle01: { member: 'default' }, smile: { member: 'smile' } },
      states: { mask: { off: { motion: 'maskoff' } } }
    }
    const scene = {
      slots: [
        { id: 'a', presentation: {} },
        { id: 'b', presentation: {} }
      ]
    }
    const planner = new Performance({ resolveModel: async () => catalog })
    const line = {
      slotId: 'a',
      text: '嗯。',
      emotion: 'neutral',
      performance: { motion: 'auto', expression: 'auto' }
    }
    const plans = await planner.resolveGuides(scene, [line, { ...line, slotId: 'b' }, line, line])
    expect(plans.map((x) => x.resolvedPerformance.motion.id)).toEqual([
      'custom',
      'custom',
      'mtn_nod01',
      'custom'
    ])
    const chosen = resolvePerformance(catalog, { motion: 'dance', expression: 'smile' }, 'neutral')
    expect(chosen.motion.id).toBe(version === 'v3' ? 'dance' : 'custom')
    if (version === 'v3') {
      expect(plans[0].resolvedPerformance.expression.id).toBe('exp_idle01')
      expect(chosen.expression.id).toBe('smile')
    }
    delete catalog.groups.neutral
    const two = await planner.resolveGuides(scene, [line, line], { timedDialogue: true })
    expect(two.map((x) => x.resolvedPerformance.motion.id)).toEqual(['mtn_nod01', 'idle'])
    expect(two[1].resolvedPerformance.motionCues).toBeUndefined()
    delete motions.mtn_nod01
    expect(resolvePerformance(catalog, null, 'neutral').motion.id).toBe('idle')
    expect(resolvePerformance(catalog, null, 'label_6').group).toBe('fear')
    delete motions.idle
    expect(resolvePerformance(catalog, null, 'neutral').motion).toBeNull()
    await planner.close()
  }
)

test('只有两种点头和待机时不连续点头', () => {
  const ids = ['mtn_nod01', 'mtn_nod02', 'mtn_idle01']
  const motions = Object.fromEntries(ids.map((id) => [id, { variants: { C: { member: id } } }]))
  let previousMotion
  const sequence = Array.from({ length: 4 }, () => {
    const result = resolvePerformance({ version: 'v3', motions }, null, 'neutral', {
      previousMotion
    })
    previousMotion = result.motion.member
    return result.motion.id
  })
  expect(sequence).toEqual(['mtn_nod01', 'mtn_idle01', 'mtn_nod01', 'mtn_idle01'])
})

test('平静对白根据台词选择手势，接话避开同名动作，重复回放一致', async () => {
  const ids = ['check01', 'serious01', 'question01', 'idle01', 'nod02', 'nod01']
  const files = ids.flatMap((id) =>
    ['C', 'L', 'R'].map((dir) => 'mtn_' + id + '_' + dir + '.motion3.json')
  )
  files.unshift('exp_idle01.motion3.json')
  const catalog = await buildModelCatalog(
    { FileReferences: { Motions: { Default: files.map((File) => ({ File })) } } },
    {},
    {},
    async (file) => file
  )
  expect(catalog.groups.idle_motion_C).toEqual(['mtn_idle01'])
  expect(catalog.groups.Default).toContain('exp_idle01')
  const scene = {
    slots: ['L', 'R'].map((direction) => ({
      id: direction,
      presentation: {},
      supportsInward: true,
      layout: { direction }
    }))
  }
  const lines = [
    ['L', '再来一次吗？'],
    ['R', '从主歌开始？'],
    ['L', '嗯，第二段。'],
    ['R', '好。'],
    ['R', '先听一下录音。'],
    ['L', '我早进了。']
  ].map(([slotId, text]) => ({
    slotId,
    text,
    emotion: 'neutral',
    performance: { motion: 'auto', expression: 'auto' }
  }))
  const planner = new Performance({ resolveModel: async () => catalog })
  try {
    const replay = async () =>
      (await planner.resolveGuides(scene, lines)).map((g) => g.resolvedPerformance.motion.member)
    const expected = [
      'question01_L',
      'check01_R',
      'nod01_L',
      'idle01_R',
      'serious01_R',
      'check01_L'
    ].map((name) => 'mtn_' + name + '.motion3.json')
    expect(await replay()).toEqual(expected)
    expect(await replay()).toEqual(expected)
  } finally {
    await planner.close()
  }
})

test('平静手势限定 V3 已知动作，避开状态副作用和缺少目标方向的动作', () => {
  const ids = ['mtn_check01', 'mtn_check02', 'mtn_serious01', 'mtn_question01', 'mtn_idle01']
  const motions = Object.fromEntries(
    ids.map((id) => [id, { variants: { C: { member: id }, R: { member: id + '_R' } } }])
  )
  delete motions.mtn_question01.variants.R
  const catalog = {
    version: 'v3',
    motions,
    states: { mask: { on: { motion: 'mtn_check01' } } },
    stateEffects: { motions: { mtn_serious01: [{ state: 'mask' }] } }
  }
  const options = { direction: 'R', theatre: true, text: 'はい？' }
  expect(resolvePerformance(catalog, null, 'neutral', options).motion.member).toBe('mtn_idle01_R')
  expect(
    resolvePerformance({ version: 'v2', motions }, null, 'neutral', { text: '是吗？' }).motion.id
  ).toBe('mtn_idle01')
  expect(resolvePerformance(catalog, null, 'neutral', { text: '是吗？' }).motion.id).toBe(
    'mtn_question01'
  )
})
