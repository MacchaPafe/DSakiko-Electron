import { expect, test, vi } from 'vitest'
import {
  identifyParts,
  trackFace
} from '../../src/renderer/src/features/labs/flashlight/landmarks.js'
import {
  illumination,
  illuminate
} from '../../src/renderer/src/features/labs/flashlight/lighting.js'

function sample() {
  const labels = ['左目', '右目', '輪郭', '鼻', '前髪', '衣装'].map((Name, i) => ({
    Name,
    Id: 'Part' + i
  }))
  const parts = { ids: labels.map((o) => o.Id), opacities: new Float32Array([1, 1, 1, 1, 0.2, 1]) }
  const parameters = { values: new Float32Array([20]), defaultValues: new Float32Array([0]) }
  const drawables = {
    opacities: new Float32Array(7),
    vertexPositions: [
      [-3, 2, -2, 3, -1, 2],
      [1, 2, 2, 3, 3, 2],
      [-8, 8, 8, 8, 0, 1], // 最大的网格没有覆盖鼻子
      [-4, 4, 4, 4, 0, -3],
      [-1, 0, 1, 0, 0, -1],
      [-4, 5, 4, 5, 0, 3],
      [-5, -4, 5, -4, 0, -8]
    ].map((a) => new Float32Array(a))
  }
  const raw = {
    parts,
    parameters,
    drawables,
    update() {
      drawables.opacities.set([0, 1, 2, 2, 3, 4, 5].map((i) => parts.opacities[i]))
    }
  }
  raw.update()
  return { raw, labels, drawables }
}

test('从轮廓中选择包含五官的网格，跟踪同一顶点并恢复姿势', () => {
  const { raw, labels, drawables } = sample()
  const parts = identifyParts(raw, labels)
  expect(parts.anchors.chin).toBe(3)
  expect(parts.material.get(drawables.vertexPositions[5])).toBe('hair')
  expect(parts.material.get(drawables.vertexPositions[6])).toBe('cloth')
  expect(raw.parameters.values[0]).toBe(20)
  expect(drawables.opacities[5]).toBeCloseTo(0.2)
  drawables.vertexPositions[3].set([2, -5], 4)
  const points = trackFace(parts, drawables, (x, y) => ({ x, y }))
  expect(points.chin).toEqual({ x: 2, y: -5 })
  expect(identifyParts(raw, [])).toBeNull()
})

test('探测中断也恢复部件、参数和绘制状态', () => {
  const { raw, labels } = sample()
  const update = raw.update
  raw.update = vi
    .fn()
    .mockImplementationOnce(update)
    .mockImplementationOnce(() => {
      throw Error('probe')
    })
    .mockImplementation(update)
  expect(() => identifyParts(raw, labels)).toThrow('probe')
  expect(raw.parts.opacities[0]).toBe(1)
  expect(raw.parameters.values[0]).toBe(20)
  expect(raw.drawables.opacities[5]).toBeCloseTo(0.2)
})

test('眼睛、皮肤、头发与服饰按材质和距离受光，关闭后还原原实例的绘制方法', () => {
  const { raw, labels, drawables } = sample()
  const parts = identifyParts(raw, labels)
  const light = { x: 0, y: 0, radius: 300, rgb: [1, 0.6, 0.2] }
  const gains = ['left', 'face', 'hair', 'cloth'].map((g) => illumination(g, 0, 0, light))
  expect(new Set(gains).size).toBe(4)
  expect(illumination('left', 500, 0, light)).toBeLessThan(0.001)
  const matrix = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    clone() {
      return this
    },
    append() {
      return this
    },
    apply(p) {
      return p
    }
  }
  const base = { R: 0.8, G: 0.8, B: 0.8, A: 0.5 }
  const renderer = {
    drawModel() {
      return this.drawMesh(0, 0, 0, null, drawables.vertexPositions[0], null, 1, 0)
    },
    drawMesh() {
      return this.getModelColor()
    },
    getClippingContextBufferForMask: () => null,
    getModelColor: () => ({ ...base })
  }
  const saved = { ...renderer }
  const rect = { width: 100, height: 100, left: 0, top: 0 }
  const surface = {
    model: {
      worldTransform: matrix,
      internalModel: {
        renderer,
        pixelsPerUnit: 1,
        originalWidth: 100,
        originalHeight: 100,
        coreModel: { getModel: () => raw }
      }
    },
    app: { screen: rect, view: { getBoundingClientRect: () => rect } }
  }
  const beam = { current: light }
  const mark = vi.fn()
  const close = illuminate(surface, parts, beam, mark)
  const tinted = renderer.drawModel()
  expect(tinted.R).toBeGreaterThan(tinted.B)
  expect(tinted.A).toBe(base.A)
  beam.current = null
  expect(renderer.drawModel()).toEqual(base)
  expect(mark).toHaveBeenCalledTimes(2)
  beam.current = light
  expect(renderer.drawModel()).toEqual(tinted)
  expect(renderer.drawMesh(0, 0, 0, null, drawables.vertexPositions[0], null, 1, 1)).toEqual(base)
  close()
  expect(renderer).toEqual(saved)
  expect(renderer.drawModel()).toEqual(base)
})
