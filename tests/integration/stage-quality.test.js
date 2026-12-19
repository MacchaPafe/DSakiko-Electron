import { expect, test, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUiPreferences } from '../../src/main/ui-preferences.js'
import {
  createStageQuality,
  qualityValues
} from '../../src/renderer/src/performance/stage-quality.js'
import { isQualityPreference, qualityPresets } from '../../src/shared/contracts/stage-quality.js'

function preferences(values = {}) {
  return {
    getItem: (key) => values[key] ?? null,
    saveItem: vi.fn(async (key, value) => {
      values[key] = value
    })
  }
}

test('桌面和触屏分别默认高画质和均衡，旧版开关继续控制场景光照', () => {
  const desktop = createStageQuality(preferences(), false)
  const touch = createStageQuality(preferences(), true)
  expect(qualityValues(desktop.getSnapshot())).toEqual({
    fps: 60,
    resolution: 2,
    antialias: true,
    lighting: 'full',
    idleFps: 0
  })
  expect(qualityValues(touch.getSnapshot())).toEqual({
    fps: 60,
    resolution: 1.5,
    antialias: true,
    lighting: 'ambient',
    idleFps: 30
  })
  const legacy = createStageQuality(preferences({ stageLighting: 'false' }), false)
  expect(legacy.getSnapshot()).toEqual({
    preset: 'custom',
    custom: { ...qualityPresets.high, lighting: 'off' }
  })
  const legacyMobile = createStageQuality(preferences({ stageLighting: 'true' }), true)
  expect(qualityValues(legacyMobile.getSnapshot()).lighting).toBe('full')
})

test('切换预设保留手动参数，抗锯齿只在下次加载采用新值，另一设备保持原样', async () => {
  const device = preferences({ stageLighting: 'false' })
  const store = createStageQuality(device, false)
  const other = createStageQuality(preferences(), true)
  const notify = vi.fn()
  const stop = store.subscribe(notify)
  await store.save({ preset: 'balanced' })
  await store.save({ fps: 120 })
  await store.save({ lighting: 'full' })
  const custom = store.getSnapshot()
  expect(custom).toEqual({
    preset: 'custom',
    custom: { ...qualityPresets.balanced, fps: 120, lighting: 'full' }
  })
  await store.save({ preset: 'power' })
  expect(qualityValues(store.getSnapshot())).toEqual({
    fps: 30,
    resolution: 1,
    antialias: false,
    lighting: 'off',
    idleFps: 15
  })
  expect(store.startupAntialias).toBe(true)
  expect(notify).toHaveBeenCalledTimes(4)
  stop()
  const reloaded = createStageQuality(device, false)
  expect(reloaded.startupAntialias).toBe(false)
  await reloaded.save({ preset: 'custom' })
  expect(reloaded.getSnapshot()).toEqual(custom)
  expect(other.getSnapshot()).toEqual({ preset: 'balanced' })
})

test('从当前档进入自定义，失败时不发布，重试后刷新生效', async () => {
  const device = preferences()
  const store = createStageQuality(device, true)
  const notify = vi.fn()
  const stop = store.subscribe(notify)
  await store.save({ preset: 'custom' })
  expect(qualityValues(store.getSnapshot())).toEqual(qualityPresets.balanced)
  device.saveItem.mockRejectedValueOnce(Error('配额已满'))
  await expect(store.save({ idleFps: 15 })).rejects.toThrow('未能保存')
  expect(qualityValues(store.getSnapshot()).idleFps).toBe(30)
  expect(notify).toHaveBeenCalledTimes(1)
  stop()
  await store.save({ idleFps: 15 })
  expect(notify).toHaveBeenCalledTimes(1)
  expect(qualityValues(createStageQuality(device, false).getSnapshot()).idleFps).toBe(15)
})

test('损坏或超范围的浏览器配置回退，桌面只接受合法的设备配置', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stage-quality-'))
  try {
    const file = join(directory, 'ui-preferences.json')
    const store = createUiPreferences(file)
    const valid = { preset: 'custom', custom: { ...qualityPresets.high, fps: 90, idleFps: 15 } }
    await store.set('stageQuality', valid)
    expect(await createUiPreferences(file).get()).toEqual({ stageQuality: valid })
    expect(await createUiPreferences(join(directory, 'other.json')).get()).toEqual({})
    for (const invalid of [
      null,
      { preset: 'custom' },
      { preset: 'bad' },
      { preset: 'high', extra: true },
      ...[
        { fps: 24 },
        { idleFps: 60 },
        { resolution: 4 },
        { antialias: 1 },
        { lighting: true }
      ].map((patch) => ({ ...valid, custom: { ...valid.custom, ...patch } }))
    ]) {
      expect(isQualityPreference(invalid)).toBe(false)
      expect(() => store.set('stageQuality', invalid)).toThrow()
      const web = createStageQuality(preferences({ stageQuality: JSON.stringify(invalid) }), true)
      expect(web.getSnapshot()).toEqual({ preset: 'balanced' })
    }
    expect(createStageQuality(preferences({ stageQuality: '{' }), false).getSnapshot()).toEqual({
      preset: 'high'
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
