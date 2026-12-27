import { optionalPlatform } from '../../host/platform.js'
import { Live2DPreview } from '../../performance/live2d-preview.js'
import { defaultStageLayout, StageLayouts, stageModelKey } from '../../performance/stage-layout.js'

/** 一个演员独立持有模型、资源租约和演出计划。播放时钟和音频由整个舞台共享。 */
export class StageActor {
  constructor(client, changed, playback) {
    this.client = client
    this.changed = changed
    this.player = playback
    this.layouts = new StageLayouts()
    this.epoch = 0
    this.visible = true
    this.state = {
      shownOutfitKey: null,
      failedOutfitKey: null,
      loading: false,
      hasModel: false,
      modelSettled: false
    }
  }

  mount(element, referenceWidth, sharedApp) {
    this.element = element
    this.surface = new Live2DPreview(element, {
      tracking: false,
      stage: true,
      sharedApp,
      getReferenceWidth: referenceWidth
    })
  }

  update(patch) {
    Object.assign(this.state, patch)
    if (!this.closed) this.changed()
  }

  // 连点时从第一次离开可见画面开始计算，迟到的目标不能延长旧模型的寿命。
  waitForFrame() {
    if (this.closed || this.deadline || this.state.waitingFrame) return
    if (!this.surface?.model) {
      this.update({ waitingFrame: true, loading: true })
      return
    }
    this.deadline = setTimeout(() => {
      this.deadline = null
      if (this.closed) return
      if (this.surface.model) this.surface.model.visible = false
      this.surface.app?.render?.()
      this.update({ waitingFrame: true, loading: true, hasModel: false })
    }, 1000)
  }
  endWait(failed = false) {
    clearTimeout(this.deadline)
    this.deadline = null
    if (this.surface?.model) {
      this.surface.model.visible = !failed
      this.surface.app?.render?.()
    }
    this.update({ waitingFrame: false, hasModel: !!this.surface?.model && !failed, loading: false })
  }
  reset() {
    this.epoch++
    this.preview = null
    this.presentation = null
    this.clearThinkingMotion()
    this.clearTimedMotion()
    this.cancelModelLoad()
    this.suspendModel()
    this.waitForFrame()
    this.planKey = null
    this.desiredPlanKey = null
    this.direction = null
    this.failedModel = null
    this.update({
      missingModel: false,
      loading: !!this.state.waitingFrame,
      modelSettled: false,
      problem: null,
      failedOutfitKey: null,
      canRetryModel: false
    })
  }
  suspendModel() {
    this.awaitingModel = true
    const adapter = this.surface?.adapter
    adapter?.setWaitingFace(false)
    adapter?.setMouthOpen(0)
    adapter?.setSpeechActive(false)
  }

  cancelModelLoad() {
    this.pendingModel?.abort.abort()
    this.pendingModel = null
  }

  showModel(presentation) {
    this.presentation = presentation
    return this.loadModel(this.preview ?? presentation)
  }

  // 试穿期间继续接收会话的真实选择，取消时回到最新服装，避免覆盖另一台设备的变更。
  previewOutfit(candidate) {
    if (this.closed || this.preview === candidate) return
    this.preview = candidate
    this.planKey = null
    void this.loadModel(candidate ?? this.presentation).then((shown) => {
      if (shown && !this.closed) this.refresh?.()
    })
  }

  async loadModel(presentation, restored = null) {
    const asset = presentation?.model ?? null
    const key = stageModelKey(presentation)
    if (!key && !this.surface?.model && !this.pendingModel && !this.state.failedOutfitKey) {
      if (this.state.waitingFrame || this.deadline) this.endWait()
      if (!this.state.modelSettled) this.update({ modelSettled: true })
      return false
    }
    if (this.pendingModel?.key === key) return this.pendingModel.promise
    if (key && this.state.failedOutfitKey === key) return false
    this.cancelModelLoad()
    if (!restored && key === this.state.shownOutfitKey && this.surface.model) {
      if (this.deadline || this.state.waitingFrame || !this.state.hasModel) this.endWait()
      this.awaitingModel = false
      this.failedModel = null
      if (!this.state.modelSettled || this.state.loading || this.state.canRetryModel)
        this.update({
          loading: false,
          modelSettled: true,
          problem: null,
          canRetryModel: false,
          failedOutfitKey: null
        })
      return true
    }
    this.failedModel = null
    if (!asset) {
      if (this.surface.model) this.surface.clear()
      this.endWait()
      this.release(this.lease)
      this.lease = null
      this.modelKey = null
      this.update({
        loading: false,
        modelSettled: true,
        hasModel: false,
        problem: null,
        canRetryModel: false,
        shownOutfitKey: null,
        failedOutfitKey: null
      })
      return false
    }
    this.suspendModel()
    this.waitForFrame()
    this.update({
      loadingAsset: asset.id,
      loading: true,
      modelSettled: false,
      problem: null,
      canRetryModel: false,
      failedOutfitKey: null
    })
    const layoutKey = this.layoutScope ? JSON.stringify([this.layoutScope, key]) : asset.id
    const started = performance.now()
    const pending = { key, abort: new AbortController() }
    const current = () => !this.closed && this.pendingModel === pending
    this.pendingModel = pending
    pending.promise = (async () => {
      let lease
      try {
        // Cubism 会在首次播放某个动作时才按原 URL 请求文件。票据重建后需要同步更新模型。
        const access =
          restored ??
          (await this.client.assets.access(
            asset,
            (next) => {
              if (
                this.closed ||
                this.pendingModel ||
                this.lease !== next.leaseId ||
                this.state.shownOutfitKey !== key
              )
                return
              this.planKey = null
              void this.loadModel(presentation, next).then((shown) => {
                if (shown) this.refresh?.()
              })
            },
            (problem) => {
              if (this.closed || this.pendingModel || this.state.shownOutfitKey !== key) return
              this.failedModel = presentation
              this.update({
                problem: '角色模型已失效，' + problem.message,
                canRetryModel: true,
                failedOutfitKey: key
              })
            },
            { modelManifest: Boolean(optionalPlatform()?.resourceCache) }
          ))
        lease = access.leaseId
        if (!current()) return false
        const replaced = await this.surface.show(access.url, current, pending.abort.signal, {
          cacheKey: JSON.stringify(['asset', asset.id]),
          bounds: access.bounds ?? presentation.bounds,
          manifest: access.manifest,
          stageDirection: this.layoutScope ? this.direction : null,
          getLayout: (version) => this.preferredLayout(version, layoutKey, key)
        })
        if (!replaced || !current()) return false
        if (this.lease !== lease) this.release(this.lease)
        this.lease = lease
        lease = null
        this.modelKey = layoutKey
        this.awaitingModel = false
        this.endWait()
        optionalPlatform()?.offline?.firstFrame?.(asset.id, performance.now() - started)
        this.update({ hasModel: true, shownOutfitKey: key })
        return true
      } catch (error) {
        if (current()) {
          this.endWait(true)
          this.failedModel = presentation
          this.awaitingModel = !this.surface.model
          this.update({
            problem: optionalPlatform()?.computer?.offline
              ? '模型未下载'
              : '角色模型加载失败：' + error.message,
            canRetryModel: true,
            failedOutfitKey: key
          })
        }
        return false
      } finally {
        if (this.lease !== lease) this.release(lease)
        if (current()) {
          this.pendingModel = null
          this.update({ loading: false, modelSettled: true })
        }
      }
    })()
    return pending.promise
  }

  retryModel() {
    const failed = this.failedModel
    if (!failed) return
    this.failedModel = null
    this.update({ failedOutfitKey: null, shownOutfitKey: null })
    this.planKey = null
    void this.loadModel(failed).then((shown) => {
      if (shown) this.refresh?.()
    })
  }

  release(id) {
    if (id) void this.client.assets.releaseAccess(id).catch(() => {})
  }

  frame(scope, value) {
    if (scope === this.layoutScope && JSON.stringify(this.savedFrame) === JSON.stringify(value))
      return
    this.layoutScope = scope
    this.savedFrame = value
    if (scope && this.surface?.model) {
      this.restoreLayout()
      if (this.mobileLayouts) this.changed()
    }
  }

  // 同个资源可能由两位演员使用，也可能在不同剧场、不同服装下复用。
  mobileKey(model = this.modelKey, outfit = this.state.shownOutfitKey) {
    return this.layoutScope ? JSON.stringify([this.layoutScope, outfit]) : model
  }

  preferredLayout(version, model = this.modelKey, outfit = this.state.shownOutfitKey) {
    if (this.mobileLayouts) return this.mobileLayouts.get(this.mobileKey(model, outfit), version)
    if (this.layoutScope) return this.savedFrame ?? defaultStageLayout(version)
    return this.layouts.get(model, version)
  }

  restoreLayout() {
    if (!this.surface?.model || !this.modelKey || this.closed) return
    this.surface.stageLayout = this.preferredLayout(this.surface.adapter.version)
    this.surface.fit()
  }

  hasMobileFrame() {
    if (!this.surface?.model || !this.mobileLayouts) return false
    const saved = this.mobileLayouts.values.get(this.mobileKey())
    return !!saved && !this.isDefaultLayout(saved)
  }

  isDefaultLayout(layout) {
    const base = defaultStageLayout(this.surface.adapter.version)
    return (
      Math.abs(layout.scale - base.scale) < 0.001 &&
      Math.abs(layout.offsetX - base.offsetX) < 0.1 &&
      Math.abs(layout.offsetY - base.offsetY) < 0.1
    )
  }

  present(slot, plan, guideId, restartMotion, idle, localAction = null) {
    const missingModel = !!slot?.missingModel && !this.preview
    if (!!this.state.missingModel !== missingModel) this.update({ missingModel })
    const direction = slot?.layout?.direction ?? 'C'
    const directionChanged = this.direction != null && this.direction !== direction
    this.direction = direction
    // 朝向切换或剧场空闲站姿过渡使用更柔和的交叉淡入，常规台词动作保持紧凑响应。
    const fadeInMs = directionChanged || (this.layoutScope && !guideId) ? 800 : null
    const epoch = this.epoch
    const planKey = JSON.stringify([guideId, plan, slot?.presentation, direction])
    if (this.localAction && !localAction && !plan?.motion) this.surface.adapter?.stopMotions()
    if (this.localAction !== localAction) this.planKey = null
    this.localAction = localAction
    if (this.thinkingMotion && this.thinkingMotion.key !== planKey)
      this.clearThinkingMotion(!plan?.motion && !this.surface.holdDialoguePose)
    if (this.timedMotion?.key !== planKey) this.clearTimedMotion(false)
    this.desiredPlanKey = planKey
    void this.showModel(slot?.presentation ?? null).then((shown) => {
      if (
        !shown ||
        epoch !== this.epoch ||
        this.closed ||
        this.desiredPlanKey !== planKey ||
        this.localAction !== localAction ||
        this.planKey === planKey ||
        !this.visible
      )
        return
      this.planKey = planKey
      if (this.layoutScope) this.surface.setStageIdle?.(idle?.motion, direction)
      else if (plan && Object.hasOwn(plan, 'idleMotion'))
        this.surface.setSingleIdle(plan.idleMotion)
      if (localAction) {
        const current = () => this.localAction === localAction
        const started = (adapter) => {
          localAction.unsubscribe = adapter.onceMotionFinish(localAction.finish)
        }
        void this.applyPlan(plan, epoch, planKey, true, current, fadeInMs, started).then(() => {
          if (!localAction.unsubscribe && current()) localAction.finish()
        })
        return
      }
      if (plan?.thinkingMotions?.length) {
        this.thinkingMotion = { plan, epoch, key: planKey, ready: true, lastStart: -Infinity }
        this.advanceThinkingMotion()
        return
      }
      if (plan?.motionCues) {
        this.timedMotion = {
          plan,
          epoch,
          key: planKey,
          restartMotion,
          adapter: this.surface.adapter,
          index: -1,
          cue: null,
          applied: false
        }
        this.advanceTimedMotion(this.player.getSnapshot().elapsedMs)
      } else void this.applyPlan(plan, epoch, planKey, restartMotion, undefined, fadeInMs)
    })
  }
  clearThinkingMotion(stop = true) {
    if (!this.thinkingMotion) return
    this.thinkingMotion.unsubscribe?.()
    if (stop && this.thinkingMotion.playing) this.surface.adapter?.stopMotions()
    this.thinkingMotion = null
    this.planKey = null
  }

  advanceThinkingMotion() {
    const cycle = this.thinkingMotion
    if (!cycle?.ready || performance.now() - cycle.lastStart < 15000) return
    cycle.ready = false
    const pool = cycle.plan.thinkingMotions
    const motion = pool[Math.floor(Math.random() * pool.length)]
    const current = () => this.thinkingMotion === cycle
    const started = (adapter) => {
      cycle.lastStart = performance.now()
      cycle.playing = true
      // SDK 在最后一帧结算后发出 motionFinish；动作时长或窗口暂停都不会提前放行重播。
      cycle.unsubscribe = adapter.onceMotionFinish(() => {
        cycle.playing = false
        cycle.ready = true
      })
    }
    void this.applyPlan(
      { ...cycle.plan, motion },
      cycle.epoch,
      cycle.key,
      false,
      current,
      null,
      started
    )
  }

  clearTimedMotion(stop = true) {
    const timed = this.timedMotion
    this.timedMotion = null
    if (stop && timed?.cue) timed.adapter?.stopMotions()
  }

  advanceTimedMotion(elapsedMs) {
    const timed = this.timedMotion
    if (!timed) return
    const cues = timed.plan.motionCues
    const index = cues.findLastIndex((cue) => cue.atMs <= elapsedMs)
    const previous = timed.cue
    if (index > timed.index) {
      timed.index = index
      const candidate = cues[index]
      timed.cue = elapsedMs < candidate.atMs + candidate.durationMs ? candidate : null
    } else if (previous && elapsedMs >= previous.atMs + previous.durationMs) {
      timed.cue = null
    } else if (timed.applied) return
    const cue = timed.cue
    // 时间表只约束何时还能启动动作。已启动的动作可以跨过句间空档自然收尾。
    timed.applied = true
    // 恢复窗口时只消费当前有效区间；异步加载完的旧动作也不能越过计划终点启动。
    const current = () =>
      this.timedMotion === timed &&
      timed.cue === cue &&
      (!cue || this.player.getSnapshot().elapsedMs < cue.atMs + cue.durationMs)
    void this.applyPlan(
      { ...timed.plan, motion: cue?.motion ?? null },
      timed.epoch,
      timed.key,
      timed.restartMotion,
      current
    )
  }

  async applyPlan(
    plan,
    epoch,
    planKey,
    restartMotion,
    isCueCurrent = () => true,
    fadeInMs = null,
    onStarted
  ) {
    const adapter = this.surface.adapter
    if (!adapter || !plan) return
    const current = () =>
      !this.closed &&
      this.visible &&
      epoch === this.epoch &&
      this.desiredPlanKey === planKey &&
      !this.awaitingModel &&
      adapter === this.surface.adapter &&
      isCueCurrent()
    if (!current()) return
    const motion = plan.motion
    try {
      if (motion) {
        const file = motion.entry?.File ?? motion.entry?.file ?? motion.member
        const groups = this.surface.motionGroups ?? {}
        // SDK 会在 motionFinish 的同一帧自动申请基础待机。用同一组与下标交接，
        // 否则同一文件在原组和待机组各起播一次，第二次会打断刚开始的淡入。
        const useIdleGroup =
          motion.member &&
          plan.idleMotion?.member === motion.member &&
          groups.StageSingleIdle?.length
        const candidates = useIdleGroup
          ? [['StageSingleIdle', groups.StageSingleIdle]]
          : Object.entries(groups)
        for (const [group, entries] of candidates) {
          const index = entries.findIndex((entry) => (entry.File ?? entry.file) === file)
          if (index < 0) continue
          // 普通交接延续相同手势，表情仍独立更新；显式重播才重新申请该动作。
          if (adapter.isPlayingMotion(group, index)) {
            if (!restartMotion && !onStarted) break
            adapter.stopMotions()
          }
          const started = await adapter.startMotion(group, index, 3, fadeInMs, true, current)
          if (started && current()) onStarted?.(adapter)
          break
        }
      }
    } catch (error) {
      if (current()) {
        adapter.stopMotions()
        this.update({ problem: error.message })
      }
    }
    if (!current()) return
    try {
      const applied = await adapter.setExpression(plan.expression?.id ?? null, current)
      if (!applied && plan.expression && current()) adapter.resetExpression()
    } catch (error) {
      if (current()) {
        adapter.resetExpression()
        this.update({ problem: error.message })
      }
    }
  }
  layout() {
    return (
      this.surface?.stageLayout ?? this.layouts.get(this.modelKey, this.surface?.adapter?.version)
    )
  }
  applyLayout(value) {
    if (!this.surface?.model || !this.modelKey) return
    if (this.mobileLayouts) {
      const key = this.mobileKey()
      // 最近操作的角色排到末尾，达到本机镜头数量上限时优先淘汰更早的条目。
      this.mobileLayouts.values.delete(key)
      if (this.isDefaultLayout(value))
        this.surface.stageLayout = defaultStageLayout(this.surface.adapter.version)
      else this.surface.stageLayout = this.mobileLayouts.set(key, value)
    } else this.surface.stageLayout = this.layouts.set(this.modelKey, value)
    this.surface.fit()
  }
  zoom(factor) {
    const layout = this.layout()
    this.applyLayout({ ...layout, scale: layout.scale * factor })
  }
  resetLayout() {
    this.applyLayout(this.layouts.reset(this.modelKey, this.surface?.adapter?.version))
  }

  dispose() {
    this.closed = true
    clearTimeout(this.deadline)
    this.reset()
    this.surface?.destroy()
    this.release(this.lease)
  }
}
