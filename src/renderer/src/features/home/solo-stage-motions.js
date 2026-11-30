import { stageModelKey } from '../../performance/stage-layout.js'

const idleIntervalMs = 25000
/** @typedef {{motion: import('../../../../shared/contracts/presentation.js').ResolvedMotion, finish: () => void, unsubscribe?: () => void}} LocalAction 播放结束或被新动作接替时释放当前窗口的订阅。 */

/** 单个窗口的单人舞台。候选来自后端，录音、登场和空闲时钟只属于当前实例。 */
export class SoloStageMotions {
  constructor(load, refresh) {
    this.load = load
    this.refresh = refresh
    this.nextIdleAt = Infinity
    this.recording = false
    /** @type {LocalAction | null} */
    this.action = null
  }

  setRecording(active) {
    if (this.recording === active) return
    this.recording = active
    this.listened = false
    this.clearAction()
    this.restartIdleClock()
    this.refresh()
  }

  clearAction() {
    this.action?.unsubscribe?.()
    this.action = null
  }

  suspend() {
    this.clearAction()
    this.eligible = false
    this.entrancePending = false
    this.nextIdleAt = Infinity
  }

  restartIdleClock() {
    this.nextIdleAt =
      this.eligible && !this.recording && !this.action && this.options?.idleGestures.length
        ? performance.now() + idleIntervalMs
        : Infinity
  }

  choose(pool) {
    if (!pool.length) return
    const motion = pool[Math.floor(Math.random() * pool.length)]
    const action = {
      motion,
      finish: () => {
        if (this.action !== action) return
        this.clearAction()
        this.restartIdleClock()
        this.refresh()
      }
    }
    this.clearAction()
    this.action = action
    this.nextIdleAt = Infinity
  }

  /** 模型或角色变化才触发登场。句中加入、异步加载期间被抢占的登场都不补播。 */
  update(slot, eligible) {
    const model = stageModelKey(slot?.presentation)
    const key = model && JSON.stringify([slot.id, model])
    if (key !== this.subject?.key) {
      this.suspend()
      this.subject = { key, loading: false }
      this.options = null
      this.entrancePending = Boolean(key && eligible)
    }
    if (!eligible || !key) {
      this.suspend()
      return
    }
    if (!this.eligible) {
      this.eligible = true
      this.restartIdleClock()
    }
    if (!this.options) {
      const subject = this.subject
      if (!subject.loading) {
        subject.loading = true
        this.load(slot.presentation)
          .then((options) => {
            if (this.subject !== subject) return
            this.options = options
            this.restartIdleClock()
            this.refresh()
          })
          .catch(() => {
            // 加载失败仍可显示模型，下次舞台更新或录音时可以重试。
            subject.loading = false
          })
      }
      return
    }
    if (this.recording) {
      this.entrancePending = false
      if (!this.listened) {
        this.listened = true
        this.choose(this.options.listening)
      }
    } else if (this.entrancePending) {
      this.entrancePending = false
      this.choose(this.options.entrance)
    }
  }

  idleGesture() {
    if (!this.eligible || this.recording || this.action || !this.options?.idleGestures.length)
      return
    this.choose(this.options.idleGestures)
    this.refresh()
  }

  tick() {
    if (performance.now() >= this.nextIdleAt) this.idleGesture()
  }

  dispose() {
    this.suspend()
    this.subject = null
  }
}
