import { expect, test, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUiPreferences } from '../../src/main/ui-preferences.js'
import { createUiPreferences as rendererPreferences } from '../../src/renderer/src/host/ui-preferences.js'
import {
  createLaboratory,
  deviceExperiments
} from '../../src/renderer/src/features/labs/runtime.js'

function sample(overrides = {}) {
  const dispose = vi.fn()
  const start = vi.fn(() => ({ dispose }))
  const load = vi.fn(async () => ({ start }))
  const experiment = {
    id: 'meter',
    scope: 'device',
    activation: 'immediate',
    defaultEnabled: false,
    load,
    ...overrides
  }
  const data = new Map()
  const device = {
    read: (id) => data.get(id),
    write: vi.fn(async (id, value) => {
      data.set(id, value)
    })
  }
  const open = () => createLaboratory([experiment], { device, host: {} })
  const lab = open()
  const status = () => lab.getSnapshot()[0]
  return { lab, open, experiment, status, data, device, dispose, start, load }
}

test('设备项不污染严格校验的旧文件，单项并发写入保留音量和导航，重启后仍按设备隔离', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'preferences-'))
  try {
    const path = join(directory, 'ui-preferences.json')
    const old = { playback: { volume: 0.2, bgmVolume: 0.3 } }
    await writeFile(path, JSON.stringify(old))
    const store = createUiPreferences(path)
    expect(await store.get()).toEqual(old)
    await writeFile(
      join(directory, 'ui-preferences.device.json'),
      JSON.stringify({ stageLighting: 'wrong', theme: 'dark', 'lab.meter': 0, unknown: true })
    )
    expect(await store.get()).toEqual({ ...old, theme: 'dark' })
    const navigation = { characterId: 'anon', chatId: null, tab: 'single-character' }
    const historySize = { width: 320, height: 560 }
    await Promise.all(
      Object.entries({
        navigation,
        historySize,
        theme: 'light',
        stageLighting: true,
        'lab.meter': true
      }).map(([k, v]) => store.set(k, v))
    )
    await store.flush()
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ ...old, navigation, historySize })
    expect(await createUiPreferences(path).get()).toEqual({
      ...old,
      navigation,
      historySize,
      theme: 'light',
      stageLighting: true,
      'lab.meter': true
    })
    const meter = { position: 'right', interval: 750, showTime: true }
    await store.set('labOptions.frame-meter', meter)
    await store.set('lab.frame-meter', true)
    await store.set('lab.frame-meter', false)
    expect(await createUiPreferences(path).get()).toMatchObject({
      'lab.frame-meter': false,
      'labOptions.frame-meter': meter
    })
    expect(await createUiPreferences(join(directory, 'other.json')).get()).toEqual({})
    for (const [key, value] of [
      ['labOptions.frame-meter', { ...meter, interval: 0 }],
      ['labOptions.frame-meter', { ...meter, position: 'invalid' }],
      ['labOptions.unknown', meter],
      ['lab../escape', true],
      ['lab.meter', 'true'],
      ['theme', 'blue'],
      ['toString', 1]
    ])
      expect(() => store.set(key, value)).toThrow()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('持久化失败不修改设备镜像和入口，原选择可重试', async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error('磁盘空间不足'))
    .mockResolvedValue(undefined)
  const prefs = rendererPreferences({ read: async () => ({ 'lab.meter': false }), write })
  await prefs.load()
  const device = deviceExperiments(prefs.device)
  const { experiment, load } = sample()
  const lab = createLaboratory([experiment], { device, host: {} })
  const leave = lab.start()
  await lab.change('meter', true)
  expect(lab.getSnapshot()[0]).toMatchObject({
    error: '磁盘空间不足',
    active: false,
    desired: true
  })
  expect(load).not.toHaveBeenCalled()
  expect(device.read('meter')).toBe(false)
  await lab.change('meter', true)
  expect(device.read('meter')).toBe(true)
  expect(lab.getSnapshot()[0]).toMatchObject({ error: null, active: true })
  leave()
})

test('加载失败可重试，后续启停不重复实例或遗留监听', async () => {
  const { lab, load, device, dispose, status } = sample()
  load.mockRejectedValueOnce(new Error('加载失败'))
  const leave = lab.start()
  await lab.change('meter', true)
  expect(status()).toMatchObject({ error: '加载失败', desired: true, active: false })
  await lab.change('meter', true)
  expect(device.write).toHaveBeenCalledOnce()
  expect(status().active).toBe(true)
  await Promise.all([
    lab.change('meter', false),
    lab.change('meter', true),
    lab.change('meter', false)
  ])
  expect(dispose).toHaveBeenCalledOnce()
  expect(status().active).toBe(false)
  await lab.change('meter', true)
  leave()
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2))
})

test('取消尚未返回的模块或已在启动的实例，过期入口不会闪现', async () => {
  const { lab, load, start, status } = sample()
  const module = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const dispose = vi.fn()
  const visible = vi.fn()
  lab.subscribe(() => {
    if (status().active) visible()
  })
  const leave = lab.start()
  load.mockReturnValueOnce(module.promise)
  const first = lab.change('meter', true)
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  const stop = lab.change('meter', false)
  module.resolve({ start })
  await Promise.all([first, stop])
  expect(start).not.toHaveBeenCalled()
  start.mockReturnValueOnce(pending.promise)
  const second = lab.change('meter', true)
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
  const cancel = lab.change('meter', false)
  expect(start.mock.calls[0][0].aborted).toBe(true)
  pending.resolve({ dispose })
  await Promise.all([second, cancel])
  expect(dispose).toHaveBeenCalledOnce()
  expect(visible).not.toHaveBeenCalled()
  leave()
})

test('重启项目支持撤销，实际入口只在新实例启动时改变', async () => {
  const { lab, open, status, load } = sample({ activation: 'restart' })
  const leave = lab.start()
  await lab.change('meter', true)
  expect(status()).toMatchObject({ desired: true, active: false, pendingRestart: true })
  await lab.change('meter', false)
  expect(status().pendingRestart).toBe(false)
  await lab.change('meter', true)
  expect(load).not.toHaveBeenCalled()
  leave()
  const next = open()
  const stop = next.start()
  await vi.waitFor(() => expect(next.getSnapshot()[0].active).toBe(true))
  await next.change('meter', false)
  expect(next.getSnapshot()[0]).toMatchObject({
    desired: false,
    active: true,
    pendingRestart: true
  })
  stop()
})

test('不可用项目隐藏，共享状态必须由服务确认并在设备间通知', async () => {
  const { lab, experiment, device } = sample({ scope: 'shared' })
  expect(lab.getSnapshot()).toEqual([])
  const listeners = new Set()
  const shared = {
    read: () => false,
    subscribe(id, fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async write(id, value) {
      for (const listener of listeners) listener(value)
    }
  }
  const create = () =>
    createLaboratory([experiment, { ...experiment, id: 'disabled', available: () => false }], {
      device,
      shared,
      host: {}
    })
  const a = create(),
    b = create()
  const stopA = a.start(),
    stopB = b.start()
  expect(a.getSnapshot()).toHaveLength(1)
  await a.change('meter', true)
  await vi.waitFor(() => expect(b.getSnapshot()[0].active).toBe(true))
  expect(a.getSnapshot()[0].active).toBe(true)
  expect(device.write).not.toHaveBeenCalled()
  stopA()
  stopB()
  expect(listeners.size).toBe(0)
})
