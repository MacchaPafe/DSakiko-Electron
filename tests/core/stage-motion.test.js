import { describe, expect, it, vi } from 'vitest'
import { sceneLight, neutralLight } from '../../src/renderer/src/features/home/scene-light.js'
import { SpeechSignal } from '../../src/renderer/src/features/home/speech-signal.js'
import { visibleLine } from '../../src/renderer/src/features/home/history-motion.js'

describe('舞台转场与音画反馈', () => {
  it('同文不同引用只交接完整可见的一句，编辑或越界时回退', () => {
    let top = 60
    const line = {
      dataset: { lineKey: 'b' },
      querySelector: vi.fn((s) => s === '.history-bubble'),
      getBoundingClientRect: () => ({ top, bottom: 120, height: 120 - top })
    }
    const other = { ...line, dataset: { lineKey: 'a' } }
    const list = {
      clientHeight: 100,
      querySelectorAll: () => [other, line],
      getBoundingClientRect: () => ({ top: 40, bottom: 140 })
    }
    const panel = { querySelector: () => list }
    expect(visibleLine(panel, 'b')).toBe(line)
    expect(visibleLine(panel, 'c')).toBeNull()
    expect(visibleLine(panel, undefined)).toBeNull()
    top = 35
    expect(visibleLine(panel, 'b')).toBeNull()
    top = 60
    line.querySelector.mockReturnValue(true)
    expect(visibleLine(panel, 'b')).toBeNull()
  })
  it('声轨只读取正在播放的采样，限频并在停止时清空', () => {
    const signal = new SpeechSignal()
    const listener = vi.fn()
    const off = signal.subscribe(listener)
    const samples = new Float32Array(1024)
    signal.sample(samples, 0)
    const quiet = signal.getSnapshot()
    signal.sample(samples.fill(0.6), 45)
    expect(signal.getSnapshot()).toBe(quiet)
    signal.sample(samples, 51)
    expect(signal.getSnapshot()).not.toBe(quiet)
    signal.reset()
    expect(signal.getSnapshot()).toBeNull()
    off()
    signal.sample(samples, 158)
    expect(listener).toHaveBeenCalledTimes(3)
  })
  it('暖光的方向随明暗翻转，冷夜保留肤色层次，纯色灯牌和透明图不投光', () => {
    const left = [255, 198, 140, 255]
    const right = [114, 73, 72, 255]
    const warm = sceneLight([...left, ...right], 2)
    const night = sceneLight([30, 42, 64, 255, 30, 42, 64, 255], 2)
    expect(warm.direction).toBeLessThan(0)
    expect(sceneLight([...right, ...left], 2).direction).toBeCloseTo(-warm.direction)
    expect(warm.tint[0]).toBeGreaterThan(warm.tint[2])
    expect(night.direction).toBe(0)
    expect(night.tint[0]).toBeLessThan(night.tint[2])
    expect(Math.min(...night.tint)).toBeGreaterThan(0.75)
    expect(sceneLight([255, 0, 0, 255, 0, 0, 0, 0], 2)).toEqual(neutralLight)
    expect(sceneLight([0, 0, 0, 0, ...left], 2).direction).toBe(0)
  })
})
