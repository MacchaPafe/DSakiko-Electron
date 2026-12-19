const bars = 21

/** 仅向可见声轨发布短时振幅，采样来自口型的同一个分析器，原始声音不会留存。 */
export class SpeechSignal {
  listeners = new Set()
  levels = new Float32Array(bars)
  snapshot = null
  last = -Infinity
  subscribe = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getSnapshot = () => this.snapshot
  sample(samples, now) {
    if (!this.listeners.size || now - this.last < 50) return
    this.last = now
    const width = samples.length / bars
    let path = ''
    for (let i = 0; i < bars; i++) {
      let sum = 0
      for (let j = Math.floor(i * width); j < Math.floor((i + 1) * width); j++)
        sum += samples[j] * samples[j]
      const amplitude = Math.min(1, Math.sqrt(sum / width) * 5)
      const level = Math.max(this.levels[i] * 0.67, amplitude)
      this.levels[i] = level
      const radius = Math.round(1 + 7 * level)
      path += 'M' + (4 + i * 5) + ' ' + (10 - radius) + 'v' + 2 * radius
    }
    this.publish(path)
  }
  reset() {
    if (this.snapshot === null) return
    this.levels.fill(0)
    this.last = -Infinity
    this.publish(null)
  }
  publish(path) {
    if (this.snapshot === path) return
    this.snapshot = path
    for (const notify of this.listeners) notify()
  }
}
