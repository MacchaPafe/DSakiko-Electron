import { test, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Live2DRuntimeAdapter } from '../../src/renderer/src/performance/live2d-adapter.js'
import { createResourceCache } from '../../src/renderer/src/host/resource-cache.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { webContent } from '../../src/server/web-content.js'

function measure(version = 'v3') {
  const update = vi.fn()
  const coreModel = { update }
  const internalModel = { coreModel, update: vi.fn(() => coreModel.update()) }
  const model = {
    deltaTime: 0,
    elapsedTime: 0,
    internalModel,
    update(dt) {
      this.deltaTime += dt
      this.elapsedTime += dt
    }
  }
  const render = vi.fn(() => {
    model.update(1)
    internalModel.update(model.deltaTime, model.elapsedTime)
    model.deltaTime = 0
  })
  const adapter = new Live2DRuntimeAdapter(model, version)
  const run = () => adapter.prepareBounds(render, 1)
  return { coreModel, internalModel, update, render, run }
}

test('首构图只画一次，V3 仍推进完整的 30 步，后续每帧恢复网格更新', () => {
  const v2 = measure('v2')
  v2.run()
  expect(v2.internalModel.update).toHaveBeenCalledTimes(1)
  const v3 = measure()
  v3.run()
  expect(v3.internalModel.update).toHaveBeenCalledTimes(30)
  expect(v3.internalModel.update).toHaveBeenLastCalledWith(1, 30)
  expect(v3.render).toHaveBeenCalledTimes(1)
  expect(v3.update).toHaveBeenCalledTimes(1)
  v3.render()
  expect(v3.update).toHaveBeenCalledTimes(2)
})

test('预热抛错时恢复原方法；不支持优化的实现回退完整绘制', () => {
  const broken = measure()
  broken.internalModel.update.mockImplementationOnce(() => {
    throw Error('物理计算失败')
  })
  expect(broken.run).toThrow('物理计算失败')
  expect(broken.coreModel.update).toBe(broken.update)
  const legacy = measure()
  Object.freeze(legacy.coreModel)
  legacy.run()
  expect(legacy.render).toHaveBeenCalledTimes(30)
})

test.each([0.5, 1, 1.5, 1000000])(
  'V2 命中构图缓存后等首帧绑定 WebGL 再更新，嘴型上限 %s',
  (maximum) => {
    const params = new Map()
    const internalModel = Object.assign(new EventEmitter(), {
      focusController: { focus: vi.fn() },
      coreModel: {
        getParamIndex: () => 7,
        getModelContext: () => ({ getParamMax: () => maximum }),
        setParamFloat: (key, value) => params.set(key, value)
      },
      update: vi.fn(() => {
        throw new Error('首帧前没有 WebGL 上下文')
      })
    })
    const model = { internalModel, deltaTime: 0, elapsedTime: 0, update: vi.fn() }
    const adapter = new Live2DRuntimeAdapter(model, 'v2')
    adapter.preparePortraitPose(null)
    expect(internalModel.update).not.toHaveBeenCalled()
    expect(model.update).not.toHaveBeenCalled()
    internalModel.emit('beforeModelUpdate')
    expect(internalModel.focusController.focus).not.toHaveBeenCalled()
    expect(params.has('PARAM_ANGLE_Z')).toBe(false)
    if (maximum === 1000000) {
      expect(params.has(7)).toBe(false)
      expect(params.get('PARAM_MOUTH_OPEN_Y')).toBe(0)
    } else {
      expect(params.get(7)).toBeCloseTo(maximum * 0.35)
      expect(params.get('PARAM_MOUTH_OPEN_Y')).toBe(0)
      expect(params.get('PARAM_EYE_L_OPEN')).toBe(1)
      expect(params.get('PARAM_EYE_R_OPEN')).toBe(1)
    }
  }
)

test('V3 只在肖像最终帧微调浅笑，保留自定义表情', () => {
  const params = new Map()
  const internalModel = Object.assign(new EventEmitter(), {
    focusController: { focus: vi.fn() },
    coreModel: {
      update: vi.fn(),
      getParameterValueById: (key) => (key === 'ParamBrowLY' ? 0.166 : -0.1),
      setParameterValueById: (key, value) => params.set(key, value)
    },
    update: vi.fn(() => internalModel.emit('beforeModelUpdate'))
  })
  const model = { internalModel, deltaTime: 0, elapsedTime: 0, update: vi.fn() }
  const adapter = new Live2DRuntimeAdapter(model, 'v3')
  adapter.setSpeechActive(false)
  adapter.preparePortraitPose('exp_smile01')
  expect(internalModel.update).toHaveBeenCalledTimes(12)
  expect(params.size).toBe(0)
  internalModel.emit('beforeModelUpdate')
  expect(internalModel.focusController.focus).not.toHaveBeenCalled()
  expect(params.has('ParamAngleZ')).toBe(false)
  expect(params.get('ParamEyeLOpen')).toBe(1)
  expect(params.get('ParamEyeROpen')).toBe(1)
  expect(params.get('ParamEyeLSmile')).toBe(0)
  expect(params.get('ParamBrowLY')).toBeCloseTo(0.0581, 4)
  expect(params.get('ParamBrowRY')).toBeCloseTo(-0.035, 4)
  expect(params.get('ParamEmo1')).toBe(0.35)
  expect(params.get('Paramfun')).toBe(0.35)
  expect(params.get('ParamMouthForm')).toBe(0.35)
  expect(params.get('ParamMouthOpenY')).toBe(0)
  params.clear()
  adapter.preparePortraitPose('custom_smile')
  internalModel.emit('beforeModelUpdate')
  expect(params.size).toBe(0)
})

test('无 IndexedDB 时依然可以从租约读取文件', async () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  try {
    const cache = createResourceCache('no-storage')
    const data = new ArrayBuffer(16)
    const signal = new AbortController().signal
    expect(await cache.read({ size: 16, digest: 'abc' }, async () => data, signal)).toBe(data)
    await expect(cache.overview()).rejects.toThrow()
  } finally {
    vi.unstubAllGlobals()
  }
})

test('静态资源按压缩权重协商，带哈希的资源长缓存，裸 SDK 走 ETag，HTML 不落盘', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-content-'))
  try {
    const asset = join(dir, 'mount-abcdefgh.js')
    const index = join(dir, 'index.html')
    const sdk = join(dir, 'live2d.min.js')
    await Promise.all(
      [asset, asset + '.br', asset + '.gz', index, sdk].map((name) => writeFile(name, name))
    )
    const fetchFile = (file, encoding, etag) =>
      webContent(
        file,
        { headers: { 'accept-encoding': encoding, 'if-none-match': etag } },
        file === index
      )
    const first = await fetchFile(asset, 'gzip, br')
    expect(first.headers).toMatchObject({
      'Content-Encoding': 'br',
      Vary: 'Accept-Encoding',
      'Cache-Control': expect.stringContaining('immutable')
    })
    expect(first.bytes.toString()).toBe(asset + '.br')
    expect((await fetchFile(asset, 'br;q=0.4,gzip')).bytes.toString()).toBe(asset + '.gz')
    expect((await fetchFile(asset, 'gzip;q=0, br;q=0')).bytes.toString()).toBe(asset)
    expect((await fetchFile(index, 'gzip')).headers['Cache-Control']).toBe('no-store')
    const script = await fetchFile(sdk, 'gzip')
    expect(script.headers['Cache-Control']).toBe('no-cache')
    expect((await fetchFile(sdk, 'gzip', script.headers.ETag)).status).toBe(304)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
