function validFade(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/** 复制自旧 WebUI 的 SDK 差异适配；每个实例只拥有一个模型。 */
export class Live2DRuntimeAdapter {
  constructor(model, version, allowIdleMotion = null) {
    this.model = model
    this.version = version
    this.transitionRequests = new WeakMap()
    this.mouthOpen = 0
    this.eyeOpenOverride = null
    this.beforeModelUpdate = () => this.applyParameterOverrides()
    this.model.internalModel?.on?.('beforeModelUpdate', this.beforeModelUpdate)
    if (allowIdleMotion) this.guardAutomaticIdle(allowIdleMotion)
    if (version === 'v3') {
      this.enableParameterOnlyAutoBreath()
      this.enableSmoothCrossFade()
    }
    this.useResourceFades()
  }

  /**
   * 仅用于离屏构图。Cubism 4 在动作、物理和姿势都推进后才用参数重算顶点。
   * 前 29 步没有人读取顶点，临时跳过当前实例的网格重算，最后一步恢复正常绘制。
   * @param {()=>void} renderFrame 推进一步并绘制。
   * @param {number} dt 每步的毫秒数。
   */
  prepareBounds(renderFrame, dt) {
    if (this.version === 'v2') return renderFrame()
    const model = this.model
    const internal = model.internalModel
    const core = internal?.coreModel
    const original = core?.update
    const descriptor = core && Object.getOwnPropertyDescriptor(core, 'update')
    const supported =
      typeof original === 'function' &&
      typeof internal.update === 'function' &&
      Number.isFinite(model.deltaTime) &&
      Number.isFinite(model.elapsedTime) &&
      (descriptor ? descriptor.configurable : Object.isExtensible(core))
    if (!supported) {
      for (let frame = 0; frame < 30; frame++) renderFrame()
      return
    }
    let remaining = 29
    try {
      Object.defineProperty(core, 'update', { configurable: true, value: () => {} })
      while (remaining > 0) {
        model.update(dt)
        internal.update(model.deltaTime, model.elapsedTime)
        model.deltaTime = 0
        remaining--
      }
    } finally {
      if (descriptor) Object.defineProperty(core, 'update', descriptor)
      else delete core.update
    }
    renderFrame()
  }

  useResourceFades() {
    const manager = this.model.internalModel?.motionManager
    if (!manager?.createMotion) return
    const resourceFades = new WeakMap()
    const create = manager.createMotion.bind(manager)
    const cubism3 = this.version === 'v3'
    manager.createMotion = (data, group, definition) => {
      const motion = create(data, group, definition)
      // 与 Python 一致，模型条目优先于动作文件。淡入、淡出独立取值，允许显式的零。
      const fadeIn = cubism3
        ? validFade(definition.FadeInTime, validFade(data.Meta?.FadeInTime, 1))
        : (definition.fade_in ?? 1000)
      const fadeOut = cubism3
        ? validFade(definition.FadeOutTime, validFade(data.Meta?.FadeOutTime, 1))
        : (definition.fade_out ?? 1000)
      resourceFades.set(motion, { fadeIn, fadeOut })
      return motion
    }
    const start = manager._startMotion.bind(manager)
    manager._startMotion = (motion, onFinish) => {
      // SDK 会复用同一动作，自动待机也会走这里。每次真正入队时恢复资源时长。
      const fades = resourceFades.get(motion)
      const request = this.transitionRequests.get(motion)
      if (!fades && !request) return start(motion, onFinish)
      if (cubism3) {
        const seconds = request && request.fadeMs / 1000
        motion.setFadeInTime(seconds ?? fades.fadeIn)
        motion.setFadeOutTime(seconds ?? fades.fadeOut)
      } else {
        motion.setFadeIn(request?.fadeMs ?? fades.fadeIn)
        motion.setFadeOut(request?.fadeMs ?? fades.fadeOut)
      }
      return start(motion, onFinish)
    }
  }

  guardAutomaticIdle(allowed) {
    const state = this.model.internalModel.motionManager.state
    const shouldRequest = state.shouldRequestIdleMotion.bind(state)
    state.shouldRequestIdleMotion = () => allowed() && shouldRequest()
    // 待机可能已在异步加载。提交空动作会按 SDK 的规则释放待机预约，保留现有动作。
    const start = state.start.bind(state)
    state.start = (motion, group, index, priority) => {
      if (priority === 1 && !allowed()) motion = null
      return start(motion, group, index, priority)
    }
  }

  enableSmoothCrossFade() {
    const manager = this.model.internalModel?.motionManager
    const queue = manager?.queueManager
    if (!manager || !queue || typeof queue.startMotion !== 'function') return
    // pixi-live2d-display 默认在 _startMotion 中调用 stopAllMotions 清空旧动作，
    // 这会使每帧 saveParameters 在无旧动作权重托底时指数加速叠加新动作，导致淡入变成瞬切；
    // 普通切换由 Cubism 按旧动作自身的时长淡出。仅小剧场指定过渡时同步新旧动作。
    manager._startMotion = (motion, onFinish) => {
      motion?.setFinishedMotionHandler?.(onFinish)
      const list = Array.isArray(queue._motions) ? queue._motions : []
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]?._motion === motion) {
          list[i].release?.()
          list.splice(i, 1)
        }
      }
      const request = this.transitionRequests.get(motion)
      const existing = request ? list.filter((entry) => entry && !entry.isTriggeredFadeOut?.()) : []
      const handle = queue.startMotion(motion, false, performance.now())
      for (const entry of existing) {
        entry.setFadeOut?.(request.fadeMs / 1000)
        entry._motion?.setFadeOutTime?.(request.fadeMs / 1000)
      }
      return handle
    }
  }

  enableParameterOnlyAutoBreath() {
    const internalModel = this.model.internalModel
    const breath = internalModel?.breath
    if (typeof breath?.setParameters !== 'function') return
    breath.setParameters([
      {
        parameterId: internalModel.idParamBreath || 'ParamBreath',
        offset: 0.5,
        peak: 0.5,
        cycle: 3.2345,
        weight: 0.5
      }
    ])
  }

  async startMotion(
    group,
    index,
    priority,
    fadeInMs = null,
    single = false,
    isCurrent = () => true
  ) {
    if (!single && fadeInMs === null) return this.model.motion(group, index, priority)
    const manager = this.model.internalModel?.motionManager
    const motion = await manager?.loadMotion?.(group, index)
    if (!motion || !isCurrent() || manager.state?.isActive(group, index)) return false
    if (single && this.version === 'v3') motion.setIsLoop?.(false)
    if (fadeInMs === null) {
      this.transitionRequests.delete(motion)
      return this.model.motion(group, index, priority)
    }
    const request = { fadeMs: fadeInMs }
    this.transitionRequests.set(motion, request)
    try {
      return await this.model.motion(group, index, priority)
    } finally {
      if (this.transitionRequests.get(motion) === request) this.transitionRequests.delete(motion)
    }
  }

  async setExpression(expressionId, isCurrent = () => true) {
    if (!expressionId) {
      this.resetExpression()
      return false
    }
    const manager = this.model.internalModel?.motionManager?.expressionManager
    const index = manager?.getExpressionIndex?.(expressionId)
    if (Number.isInteger(index) && index >= 0) {
      await manager.loadExpression(index)
      if (!isCurrent()) return false
      if (manager.expressions?.[index] === manager.currentExpression) return true
    }
    if (!isCurrent()) return false
    return this.model.expression(expressionId)
  }

  setWaitingFace(waiting) {
    if (waiting === (this.waitingBlinkAt !== undefined)) return
    const internal = this.model.internalModel
    if (waiting) {
      this.waitingBlinkAt = performance.now() + 900 + Math.random() * 500
      // SDK 在有动作时会跳过自动眨眼。句间由适配器统一处理，避免与 SDK 叠加。
      this.waitingFaceEyeBlink = internal?.eyeBlink
      if (this.waitingFaceEyeBlink) internal.eyeBlink = null
      this.applyMouthOpen()
    } else {
      this.waitingBlinkAt = undefined
      if (this.waitingFaceEyeBlink) internal.eyeBlink = this.waitingFaceEyeBlink
      this.waitingFaceEyeBlink = null
    }
  }

  applyWaitingBlink() {
    const now = performance.now()
    const elapsed = now - this.waitingBlinkAt
    if (elapsed < 0) return
    if (elapsed >= 250) {
      this.waitingBlinkAt = now + 3000 + Math.random() * 2000
      return
    }
    const openness = elapsed < 90 ? 1 - elapsed / 90 : Math.max(0, (elapsed - 120) / 130)
    // 在动作、表情与物理都结算后收拢眼睑，保留原有的眯眼和左右眼差异。
    const { left, right } = this.getEyeOpen()
    this.applyEyeOpen(left * openness, right * openness)
  }

  resetExpression() {
    this.model.internalModel?.motionManager?.expressionManager?.resetExpression?.()
  }

  stopMotions() {
    this.model.internalModel?.motionManager?.stopAllMotions?.()
  }

  isPlayingMotion(group, index) {
    const state = this.model.internalModel?.motionManager?.state
    return state?.currentGroup === group && state.currentIndex === index
  }

  onceMotionFinish(callback) {
    const motionManager = this.model.internalModel?.motionManager
    if (!motionManager?.once) return () => {}
    motionManager.once('motionFinish', callback)
    return () => motionManager.off?.('motionFinish', callback)
  }

  setMouthOpen(value) {
    this.mouthOpen = Math.max(0, Math.min(1, value))
    this.applyMouthOpen()
  }

  applyMouthOpen() {
    const waiting = this.waitingBlinkAt !== undefined
    if (!waiting && this.preserveExpressionMouth) return
    const openness = waiting ? 0 : this.mouthOpen
    const coreModel = this.model.internalModel?.coreModel
    if (this.version === 'v3') {
      coreModel?.setParameterValueById?.('ParamMouthOpenY', openness)
      return
    }
    coreModel?.setParamFloat?.('PARAM_MOUTH_OPEN_Y', openness)
  }

  getEyeOpen() {
    const coreModel = this.model.internalModel?.coreModel
    if (this.version === 'v3') {
      return {
        left: coreModel?.getParameterValueById?.('ParamEyeLOpen') ?? 1,
        right: coreModel?.getParameterValueById?.('ParamEyeROpen') ?? 1
      }
    }
    return {
      left: coreModel?.getParamFloat?.('PARAM_EYE_L_OPEN') ?? 1,
      right: coreModel?.getParamFloat?.('PARAM_EYE_R_OPEN') ?? 1
    }
  }

  setEyeOpenOverride(left, right) {
    this.eyeOpenOverride = {
      left: Math.max(0, Math.min(1, left)),
      right: Math.max(0, Math.min(1, right))
    }
    this.applyEyeOpenOverride()
  }

  clearEyeOpenOverride() {
    this.eyeOpenOverride = null
  }

  applyEyeOpenOverride() {
    if (!this.eyeOpenOverride) return
    this.applyEyeOpen(this.eyeOpenOverride.left, this.eyeOpenOverride.right)
  }

  applyEyeOpen(left, right) {
    const coreModel = this.model.internalModel?.coreModel
    if (this.version === 'v3') {
      coreModel?.setParameterValueById?.('ParamEyeLOpen', left)
      coreModel?.setParameterValueById?.('ParamEyeROpen', right)
      return
    }
    coreModel?.setParamFloat?.('PARAM_EYE_L_OPEN', left)
    coreModel?.setParamFloat?.('PARAM_EYE_R_OPEN', right)
  }

  applyParameterOverrides() {
    this.applyMouthOpen()
    if (this.eyeOpenOverride) this.applyEyeOpenOverride()
    else if (this.waitingBlinkAt !== undefined) this.applyWaitingBlink()
  }

  setSpeechActive(active) {
    this.preserveExpressionMouth = this.version === 'v3' && !active
  }

  destroy() {
    this.setMouthOpen(0)
    this.model.internalModel?.off?.('beforeModelUpdate', this.beforeModelUpdate)
    this.stopMotions()
    this.model.destroy({
      children: true,
      texture: true,
      baseTexture: true
    })
  }
}

/**
 * 为两代 SDK 提供共同的参数和动作操作。
 * @param {object} model Pixi Live2D 模型实例。
 * @param {'v2'|'v3'} version 已读取模型 JSON 的版本。
 * @param {(() => boolean) | null} [allowIdleMotion] 正式舞台允许 SDK 自动请求待机的时机。
 * @returns {Live2DRuntimeAdapter} 独占该模型的适配器。
 */
export function createRuntimeAdapter(model, version, allowIdleMotion = null) {
  if (version !== 'v2' && version !== 'v3') {
    throw new Error(`不支持的 Live2D 版本：${version}`)
  }
  return new Live2DRuntimeAdapter(model, version, allowIdleMotion)
}
