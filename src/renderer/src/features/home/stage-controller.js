import { dialogueMarkdown } from '../../../../shared/dialogue-markdown.js'
import { alignSoloReplay } from './solo-replay.js'
import { SpeechSignal } from './speech-signal.js'
import { dialogueKey } from './history.js'
import { StageActor } from './stage-actor.js'
import { SoloStageMotions } from './solo-stage-motions.js'
import { Performance } from '../../performance/interface.js'
import { createAudioOutput } from '../../performance/audio-output.js'
import { stageModelKey } from '../../performance/stage-layout.js'
import {
  dialogueSpeakerNames,
  isReplayableDialogue,
  lastDialogueEntry
} from '../../../../shared/chat-history.js'

/** @typedef {import('../../../../shared/contracts/presentation.js').ReplayMaterials} ReplayMaterials */
/** @typedef {{recording?:boolean, muted: boolean, text: string, name: string, speakerId?:string, lineKey?:string, lineId?:string, guideId: string|null, translation: string|null, canReplayLine: boolean, replayingLine: boolean, lineReplayError: string|null, problem: string|null, loading: boolean, hasModel: boolean, modelsSettled: boolean, canRetryModel: boolean, characterId?:string|null, shownOutfitKey: string|null, failedOutfitKey: string|null, sides: boolean[]|null, mobileAdjusted?:boolean}} StageState 本地字幕和模型状态；modelsSettled 表示各模型均已绘制、确认缺省或明确失败。 */
const WAITING_FACE_DELAY_MS = 300
const IDLE_FRAME_DELAY_MS = 10000

/** 逐字进度只通知字幕，避免每个字都重绘整页和侧栏。 */
export class SubtitleProgress {
  signal = new SpeechSignal()
  count = 0
  listeners = new Set()
  getSnapshot = () => this.count
  subscribe = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  set(count) {
    if (count === this.count) return
    this.count = count
    for (const listener of this.listeners) listener()
  }
}

/** @returns {StageState} 首次挂载和控制器共用的空舞台。 */
export function initialStageState() {
  return {
    muted: false,
    text: '',
    lineKey: undefined,
    name: '',
    translation: null,
    guideId: null,
    canReplayLine: false,
    replayingLine: false,
    lineReplayError: null,
    problem: null,
    loading: false,
    hasModel: false,
    modelsSettled: false,
    canRetryModel: false,
    shownOutfitKey: null,
    failedOutfitKey: null,
    sides: null
  }
}

/** 正式舞台的资源与输出边界：共享预览加载器，跟随后端计划，实例不随面板开关重建。 */
export class StageController {
  /** @param {import('../../backend/client.js').BackendClient} client 业务连接。 @param {(state: StageState) => void} publish 展示快照。 @param {SubtitleProgress} subtitles 字幕订阅源。 */
  constructor(client, publish, subtitles = new SubtitleProgress()) {
    Object.assign(this, { client, publish, subtitles })
    this.epoch = 0
    this.visible = true
    this.lastActiveAt = performance.now()
    this.actors = []
    this.localMotions = new SoloStageMotions(
      async (presentation) => client.performance.getLocalStageMotions(presentation),
      () => this.progress(this.player.getSnapshot())
    )
    this.state = initialStageState()
    this.output = createAudioOutput(client, { onSpeechAudio: (audio) => this.analyse(audio) })
    this.player = new Performance({ client, output: this.output })
    this.actors.push(this.createActor())
    this.stopPlayer = this.player.observe((snapshot) => {
      // 模型加载期间也能静音，不能依赖绘制循环是否已启动。
      if (this.state.muted !== snapshot.playback.muted)
        this.update({ muted: snapshot.playback.muted })
      this.progress(snapshot)
    })
  }
  createActor() {
    const actor = new StageActor(this.client, () => this.publishActors(), this.player)
    actor.refresh = () => this.progress(this.player.getSnapshot())
    return actor
  }

  renderPortrait(url, signal, options) {
    return this.actors[0].surface.renderPortrait(url, signal, options)
  }
  publishActors() {
    const states = this.actors.map((actor) => actor.state)
    const failure = states.find((actor) => actor.problem)
    this.update({
      ...states[0],
      mobileAdjusted: this.actors.some((actor) => actor.hasMobileFrame()),
      loading: states.some((item) => item.loading),
      hasModel: states.some((item) => item.hasModel),
      modelsSettled: states.every((item) => item.modelSettled),
      problem: failure?.problem ?? null,
      canRetryModel: Boolean(failure?.canRetryModel),
      actors: states.map((item) => ({ ...item }))
    })
  }

  mount(element) {
    this.element = element
    this.mountActor(this.actors[0])
    this.actors[0].surface.app.ticker.add(() => this.tick())
    this.dragStart = (event) => {
      if (this.dual) return
      this.lastModelPress = null
      if (this.drag || event.button !== 0 || !this.actors[0].surface.model || this.state.loading)
        return
      this.drag = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        key: this.actors[0].modelKey,
        layout: this.actors[0].layout()
      }
      element.setPointerCapture(event.pointerId)
    }
    this.dragMove = (event) => {
      if (
        !this.drag ||
        this.drag.pointerId !== event.pointerId ||
        this.drag.key !== this.actors[0].modelKey
      )
        return
      if (Math.hypot(event.clientX - this.drag.x, event.clientY - this.drag.y) >= 4)
        this.drag.moved = true
      if (!this.drag.moved) return
      const rect = element.getBoundingClientRect()
      const surface = this.actors[0].surface
      const ratio = surface.mobileFrame
        ? (surface.layoutScale * rect.width) / element.clientWidth || 1
        : Math.min(rect.width / 1120, rect.height / 1024) || 1
      this.actors[0].applyLayout({
        ...this.drag.layout,
        offsetX: this.drag.layout.offsetX + (event.clientX - this.drag.x) / ratio,
        offsetY: this.drag.layout.offsetY + (event.clientY - this.drag.y) / ratio
      })
    }
    this.dragEnd = (event) => {
      if (!this.drag || this.drag.pointerId !== event.pointerId) return
      // 松手位置可能没有对应的 pointermove，丢失捕获时的坐标则不能用于定位。
      if (event.type === 'pointerup') this.dragMove(event)
      const { moved, key } = this.drag
      this.drag = null
      if (event.type === 'pointerup' && !moved && key === this.actors[0].modelKey) {
        const surface = this.actors[0].surface
        const rect = element.getBoundingClientRect()
        const point = surface.model?.toLocal({
          x: ((event.clientX - rect.left) * surface.app.screen.width) / rect.width,
          y: ((event.clientY - rect.top) * surface.app.screen.height) / rect.height
        })
        const bounds = surface.bounds
        if (
          point &&
          bounds &&
          point.x >= bounds.left &&
          point.x <= bounds.left + bounds.width &&
          point.y >= bounds.top &&
          point.y <= bounds.top + bounds.height
        ) {
          if (this.actors[0].surface.mobileFrame) this.lastModelPress = event.pointerId
          // 移动剧情的轻触属于播放器，拖动和缩放仍由画布处理。
          if (!surface.mobileFrame || !this.player.storyCaptions) this.localMotions.idleGesture()
        }
      }
    }
    this.noteActivity = () => {
      this.localMotions.restartIdleClock()
      this.wakeStage()
    }
    element.ownerDocument?.addEventListener('wheel', this.wakeStage, {
      capture: true,
      passive: true
    })
    element.addEventListener('pointermove', this.wakeStage)
    element.ownerDocument?.defaultView?.addEventListener('resize', this.wakeStage)
    element.ownerDocument?.addEventListener('pointerdown', this.noteActivity, true)
    element.ownerDocument?.addEventListener('keydown', this.noteActivity, true)
    element.addEventListener('pointerdown', this.dragStart)
    element.addEventListener('pointermove', this.dragMove)
    element.addEventListener('pointerup', this.dragEnd)
    element.addEventListener('lostpointercapture', this.dragEnd)
    this.element = element
  }
  mountActor(actor, sharedApp) {
    const element = document.createElement('div')
    element.className = 'stage-actor'
    this.element.appendChild(element)
    actor.mount(element, () => 1120, sharedApp)
  }

  setSceneLight(light) {
    this.light = light
    if (!this.obscured) for (const actor of this.actors) actor.surface?.setSceneLight(light)
  }

  configureStage(dual, chatId) {
    if (this.dual === dual && this.chatId === chatId) return
    if (!dual && !this.dual) {
      this.chatId = chatId
      return
    }
    this.dual = dual
    this.chatId = chatId
    this.element?.classList.toggle('two-actors', dual)
    if (dual && this.actors.length === 1) {
      const actor = this.createActor()
      this.actors.push(actor)
      // 两个 Cubism 模型共用 WebGL 上下文，遮罩和纹理会在同一帧按舞台顺序绘制。
      this.mountActor(actor, this.actors[0].surface.app)
      actor.surface.setVisible(this.visible && !this.obscured)
    } else if (!dual && this.actors.length === 2) {
      const actor = this.actors.pop()
      actor.dispose()
      actor.element.remove()
    }
    this.actors.forEach((actor, index) => {
      actor.surface.stageSlot = dual ? (index === 0 ? -1 : 1) : 0
      actor.surface.stageCenter = 0.5
      if (this.light && !this.obscured) actor.surface.setSceneLight(this.light)
      actor.frame(null, null)
      actor.reset()
      void actor.showModel(null)
      actor.surface?.fit?.()
    })
  }

  update(patch) {
    this.state = { ...this.state, ...patch }
    if (!this.closed) this.publish(this.state)
  }
  /**
   * @param {string|null} characterId 当前角色。
   * @param {string|null} chatId 已保存的对话，草稿时为空。
   * @param {string|null} sequenceId 活跃对话的演出计划。
   * @param {import('../../../../shared/contracts/presentation.js').ModelPresentation} [draftPresentation] 空白对话临时选中的服装。
   * @param {boolean} [theatre] 是否使用双人舞台。
   * @returns {Promise<void>} 跟随实时演出，序列就绪前可先显示模型。
   */
  async select(characterId, chatId, sequenceId, draftPresentation, theatre = false, draftFormId) {
    this.draftSlot = null
    this.localMotions.suspend()
    if (theatre) this.localMotions.dispose()
    this.configureStage(theatre && Boolean(chatId), chatId)
    const epoch = ++this.epoch
    this.actors.forEach((actor) => actor.clearTimedMotion())
    const selectionKey = JSON.stringify([
      characterId,
      chatId,
      draftFormId,
      stageModelKey(draftPresentation)
    ])
    if (this.selectionKey !== selectionKey) {
      this.selectionKey = selectionKey
      this.actors.forEach((actor) => actor.reset())
      this.update({
        loading: this.actors.some((a) => a.state.waitingFrame),
        problem: null,
        canRetryModel: false,
        failedOutfitKey: null,
        sides: null
      })
    }
    this.history = null
    this.restoredSubtitle = null
    this.lineReplaySource = null
    this.player.follow(null)
    this.stopReplay()
    this.guideId = null
    this.subtitles.set(0)
    this.update({
      chatId,
      characterId,
      text: '',
      lineKey: undefined,
      name: '',
      guideId: null,
      canReplayLine: false,
      lineReplayError: null
    })
    if (sequenceId) {
      this.player.follow(sequenceId)
      return
    }
    try {
      let presentation = null
      // 双人首帧等正式场景，避免短暂展示末句说话人的单人构图。
      if (theatre) {
        if (!chatId) await this.actors[0].showModel(null)
        return
      }
      if (chatId) presentation = await this.client.conversations.getStagePresentation(chatId)
      else if (characterId) {
        presentation =
          draftPresentation ??
          (
            await this.client.characters.getPresentation(
              characterId,
              draftFormId ? { formId: draftFormId } : {}
            )
          ).presentation
      }
      if (epoch !== this.epoch || this.closed) return
      if (!chatId) {
        this.draftSlot = { id: characterId, presentation }
        this.progress(this.player.getSnapshot())
      }
      await this.actors[0].showModel(presentation)
    } catch (error) {
      if (epoch === this.epoch) {
        this.actors.forEach((actor) => actor.endWait(true))
        this.update({ problem: error.message, modelsSettled: true, loading: false })
      }
    }
  }

  /**
   * @param {import('../../../../shared/contracts/presentation.js').AudioMaterial} audio 已保存的单句音频。
   * @param {AbortSignal} signal 记录面板取消回放时撤销音频输出。
   * @param {(error?: Error) => void} onStop 播放结束或失败时恢复按钮。
   * @returns {void} 只使用本地语音音轨，不切换演出进度。
   */
  playHistoryAudio(audio, signal, onStop) {
    void this.output.playPreview(audio, { volume: this.player.outputVolume, signal, onStop })
  }
  /**
   * @param {string} chatId 来源对话。 @param {string} turnId 要播放的轮次。
   * @param {(error?: Error) => void} onStop 结束、取消或加载失败。
   * @returns {Promise<void>} 仅请求已保存的演出材料，计时由当前窗口负责。
   */
  replayTurn(chatId, turnId, onStop) {
    return this.replay(
      chatId,
      'turn',
      () =>
        this.client.conversations.getReplayMaterials(
          chatId,
          this.dual ? { kind: 'script' } : { kind: 'turn', turnId }
        ),
      onStop
    )
  }
  /**
   * @param {string|null} chatId 当前对话。
   * @returns {Promise<void>} 从头重播舞台上的这一句，或停止当前单句／整轮回放。
   */
  async replayLine(chatId) {
    if (!chatId) return
    if (this.replayRequest) {
      this.stopReplay(chatId)
      return
    }
    const source = this.lineReplaySource
    if (!source) return
    // 正在播放的 Guide 已有解析结果；静态字幕只有历史定位，需要读取保存的材料。
    await this.replay(
      chatId,
      'line',
      () =>
        source.materials ??
        this.client.conversations.getReplayMaterials(chatId, { kind: 'line', line: source.line }),
      (error) => this.update({ replayingLine: false, lineReplayError: error?.message ?? null })
    )
  }
  /**
   * @param {string} chatId 来源对话。
   * @param {'line'|'turn'} kind 回放范围。
   * @param {() => ReplayMaterials | Promise<ReplayMaterials>} getMaterials 可直接使用或异步读取的演出材料。
   * @param {(error?: Error) => void} onStop 结束、取消或加载失败。
   * @returns {Promise<void>} 当前窗口独占回放。
   */
  async replay(chatId, kind, getMaterials, onStop) {
    this.stopReplay()
    const request = { chatId, kind, finish, getMaterials }
    const controller = this
    function finish(error) {
      if (controller.replayRequest !== request) return
      controller.replayRequest = null
      if (controller.player.mode === 'replay') {
        for (const actor of controller.actors) {
          actor.clearThinkingMotion(false)
          actor.clearTimedMotion(false)
          actor.planKey = null
          actor.desiredPlanKey = null
          actor.surface?.adapter?.stopMotions()
        }
        controller.player.resumeLive()
      }
      if (controller.player.readingLog) controller.syncActorVisibility()
      onStop(error)
    }
    this.replayRequest = request
    if (kind === 'line') this.update({ replayingLine: true, lineReplayError: null })
    try {
      const materials = await getMaterials()
      if (this.replayRequest !== request) return
      if (!this.visible) return finish()
      if (!materials.guides.length) throw new Error('没有可回放的台词。')
      this.actors.forEach((actor) => actor.clearTimedMotion())
      this.actors.forEach((actor) => {
        actor.planKey = null
        actor.desiredPlanKey = null
      })
      const current = this.player.latest?.progress?.scene
      const playback = this.dual
        ? materials
        : alignSoloReplay(materials, current, this.actors[0].surface)
      this.player.replay(playback, { kind, onEnd: finish })
      if (this.player.readingLog) this.syncActorVisibility()
    } catch (error) {
      finish(error)
    }
  }
  /** @param {string} [chatId] 指定对话时，迟到的发送确认只停止该对话的回放。 @returns {void} 停止加载或播放，恢复实时舞台。 */
  stopReplay(chatId) {
    const request = this.replayRequest
    if (request && (!chatId || chatId === request.chatId)) request.finish()
    else if (chatId && chatId === this.chatId && this.player.replaySession?.turnId)
      this.player.resumeLive()
  }
  /**
   * @param {import('../../../../shared/contracts/conversation.js').ConversationSnapshot|null} snapshot 当前聊天的正式快照。
   * @param {import('../../../../shared/contracts/conversation.js').StageSubtitle|null} [restoredSubtitle] 完整快照到达前可显示的已保存末句。
   * @returns {void} 恢复静态末句，不创建回放、不触发历史音频。
   */
  setHistory(snapshot, restoredSubtitle = null) {
    const presentation = snapshot?.chat.meta.settings?.presentation
    if (this.replayRequest && this.orientation !== presentation?.orientation)
      this.player.refreshReplay(this.replayRequest.getMaterials)
    this.orientation = presentation?.orientation
    this.frames = presentation?.frames
    const entry = lastDialogueEntry(snapshot?.chat, Date.now())
    this.history = entry ? { ...entry, ...dialogueSpeakerNames(snapshot.chat, entry) } : null
    this.restoredSubtitle = snapshot ? null : restoredSubtitle
    this.historyAllowed = !snapshot?.activeTurnId && (!snapshot || snapshot.activity === 'idle')
    this.progress(this.player.getSnapshot())
  }
  showHistory(scene) {
    if (!this.historyAllowed) return
    const line = this.history?.line
    const slot = scene?.slots.find((item) => item.id === line?.speakerId)
    const subtitle = line ?? this.restoredSubtitle
    this.guideId = null
    this.lineReplaySource = line && isReplayableDialogue(line) ? { line: this.history.ref } : null
    this.subtitles.set(dialogueMarkdown(subtitle?.text).count)
    this.update({
      speakerId: line?.speakerId,
      text: subtitle?.text ?? '',
      lineId: line?.id,
      lineKey: dialogueKey(this.chatId, this.history?.ref),
      translation: subtitle?.translation ?? null,
      name:
        this.history?.personalityName ??
        slot?.displayName ??
        this.history?.name ??
        this.restoredSubtitle?.name ??
        '',
      guideId: null,
      canReplayLine: Boolean(this.lineReplaySource)
    })
  }
  progress(snapshot) {
    if (!this.actors[0]?.surface || this.closed) return
    if (this.state.waiting !== snapshot.waiting) this.update({ waiting: snapshot.waiting })
    const progress = snapshot.progress
    const current = progress?.current ?? progress?.transition
    if (this.obscured) this.syncSignalTimer(current)
    if (current && snapshot.manualPauseMs === null) this.wakeStage()
    const slot =
      progress?.scene.slots.find((item) => item.id === current?.guide.slotId) ??
      progress?.scene.slots.find((item) => item.id === this.history?.line.speakerId) ??
      progress?.scene.slots[0]
    if (!progress) {
      for (const actor of this.actors) actor.surface.holdDialoguePose = false
      this.actors.forEach((actor) => actor.clearThinkingMotion())
      this.actors.forEach((actor) => actor.clearTimedMotion())
      for (const actor of this.actors) actor.desiredPlanKey = null
      if (this.draftSlot) {
        const presentation = this.preview?.[this.draftSlot.id]
        const slot = presentation ? { ...this.draftSlot, presentation } : this.draftSlot
        this.presentSolo(this.actors[0], slot, null, this.visible, null, false, null)
      } else this.localMotions.suspend()
      this.showHistory(null)
      return
    }
    this.slots = progress.scene.slots
    const holdDialoguePose =
      snapshot.mode === 'replay' || Boolean(progress.current) || Boolean(progress.holdDialoguePose)
    for (const [index, actor] of this.actors.entries()) {
      const base = this.dual ? this.slots[index] : slot
      const preview = !current && this.preview?.[base?.id]
      const target = preview ? { ...base, presentation: preview } : base
      const speaking = Boolean(
        snapshot.manualPauseMs === null && current && target?.id === current.guide.slotId
      )
      const idle = progress.defaultPerformances?.find(
        (entry) => entry.slotId === target?.id
      )?.resolvedPerformance
      actor.frame(
        this.dual ? JSON.stringify([this.chatId, target?.id, target?.outfitKey]) : null,
        this.frames?.[target?.id]?.[target?.outfitKey]
      )
      if (!speaking && actor.speaking) {
        actor.surface.adapter?.setMouthOpen(0)
        actor.surface.adapter?.setSpeechActive(false)
      }
      actor.speaking = speaking
      actor.surface.holdDialoguePose = holdDialoguePose
      let plan = idle
      if (speaking) plan = current.guide.resolvedPerformance
      else if (holdDialoguePose) plan = null
      const guideId = speaking ? current.guideId : null
      const restart = snapshot.mode === 'replay' && this.replayRequest?.kind === 'line' && speaking
      if (this.dual) actor.present(target, plan, guideId, restart, idle)
      else {
        const eligible =
          this.visible &&
          !current &&
          !holdDialoguePose &&
          (!progress.activity || progress.activity === 'idle') &&
          (!progress.dialoguePhase || progress.dialoguePhase === 'inactive') &&
          progress.state !== 'waiting' &&
          !idle?.thinkingMotions
        this.presentSolo(actor, target, plan, eligible, guideId, restart, idle)
      }
    }
    const sides = this.slots.map((item) => item.supportsInward)
    if (this.dual && JSON.stringify(sides) !== JSON.stringify(this.state.sides))
      this.update({ sides })
    if (current?.guide.text) {
      const lineReplayError = this.guideId === current.guideId ? this.state.lineReplayError : null
      this.guideId = current.guideId
      this.lineReplaySource = progress.current
        ? { materials: { scene: progress.scene, guides: [current.guide] } }
        : null
      this.subtitles.set(snapshot.revealedCharacters)
      this.update({
        speakerId: slot?.id,
        text: current.guide.text,
        lineId: current.guide.lineRef?.lineId,
        lineKey: dialogueKey(this.chatId, current.guide.lineRef),
        translation: current.guide.translation,
        name: slot?.displayName ?? '',
        guideId: current.guideId,
        canReplayLine: Boolean(this.lineReplaySource),
        lineReplayError
      })
    } else if (this.historyAllowed) this.showHistory(progress.scene)
    else if (this.state.text) this.subtitles.set(dialogueMarkdown(this.state.text).count)
    if (snapshot.problem) this.update({ problem: snapshot.problem.message })
  }
  setRecording(active) {
    if (active) this.wakeStage()
    this.update({ recording: active })
    this.localMotions.setRecording(active)
  }

  presentSolo(actor, slot, plan, eligible, guideId, restart, idle) {
    eligible = eligible && !this.obscured
    this.localMotions.update(slot, eligible)
    const { action, options } = this.localMotions
    if (eligible && options && (action || !plan || plan.group === 'idle_motion')) {
      plan = {
        motion: action?.motion ?? options.idleMotion,
        idleMotion: options.idleMotion,
        expression: options.expression
      }
    }
    actor.present(slot, plan, guideId, restart, idle, action)
  }
  analyse(audio) {
    this.subtitles.signal.reset()
    this.audio = audio
    if (this.obscured) this.syncSignalTimer()
    this.source?.disconnect()
    this.analyser?.disconnect()
    this.speechOutput?.disconnect()
    this.speechOutput = null
    this.source = null
    this.analyser = null
    this.mouth = 0
    if (!audio) return
    try {
      this.context ??= new AudioContext()
      void this.context.resume().catch(() => {})
      this.source = this.context.createMediaElementSource(audio)
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = 1024
      this.samples = new Float32Array(this.analyser.fftSize)
      this.source.connect(this.analyser)
      // 音量在口型取样之后生效，静音和调低音量都不改变角色张嘴的幅度。
      this.speechOutput = this.context.createGain()
      this.analyser.connect(this.speechOutput)
      this.speechOutput.connect(this.context.destination)
      return this.speechOutput.gain
    } catch {
      /* 口型分析不可用时仍保留普通音频播放。 */
    }
  }
  wakeStage = () => {
    this.lastActiveAt = performance.now()
    if (this.idle) {
      this.idle = false
      this.actors[0].surface.setIdle(false)
    }
  }

  // 空闲手势也在播放动作，不能只根据最后一次键鼠操作判断是否降帧。
  updateIdle(current, snapshot) {
    const active =
      this.drag ||
      this.state.loading ||
      this.state.recording ||
      this.localMotions.action ||
      snapshot.progress?.activity === 'thinking' ||
      snapshot.progress?.activity === 'voice-input' ||
      (current && snapshot.manualPauseMs === null) ||
      this.actors.some((actor) => actor.thinkingMotion)
    if (active) this.wakeStage()
    else if (!this.idle && performance.now() - this.lastActiveAt >= IDLE_FRAME_DELAY_MS) {
      this.idle = true
      this.actors[0].surface.setIdle(true)
    }
  }

  tick() {
    if (!this.visible) return
    if (!this.obscured) this.localMotions.tick()
    let target = 0
    if (this.analyser && this.audio && !this.audio.paused && !this.audio.ended) {
      this.analyser.getFloatTimeDomainData(this.samples)
      this.subtitles.signal.sample(this.samples, performance.now())
      const sum = this.samples.reduce((value, sample) => value + sample * sample, 0)
      const rms = Math.sqrt(sum / this.samples.length)
      if (rms > 0.008) target = Math.min(1, rms * 1.4)
    } else this.subtitles.signal.reset()
    this.mouth = (this.mouth ?? 0) + (target - (this.mouth ?? 0)) * 0.35
    const snapshot = this.player.getSnapshot()
    const current = snapshot.progress?.current ?? snapshot.progress?.transition
    if (this.obscured) {
      if (current && current.guideId === this.guideId)
        this.subtitles.set(snapshot.revealedCharacters)
      return
    }
    this.updateIdle(current, snapshot)
    const waitingForLine =
      this.player.storyCaptions && (snapshot.manualPauseMs ?? 0) >= WAITING_FACE_DELAY_MS
    for (const [index, actor] of this.actors.entries()) {
      if (!actor.awaitingModel) {
        const voicing = Boolean(
          actor.speaking && this.audio && !this.audio.paused && !this.audio.ended
        )
        const waitingSpeaker =
          waitingForLine &&
          (!this.dual || snapshot.progress.scene.slots[index]?.id === current?.guide.slotId)
        actor.surface.adapter?.setWaitingFace(waitingSpeaker)
        actor.surface.adapter?.setSpeechActive(voicing)
        actor.surface.adapter?.setMouthOpen(voicing ? this.mouth : 0)
      }
      actor.advanceTimedMotion(snapshot.elapsedMs)
      actor.advanceThinkingMotion()
    }
    if (current && current.guideId === this.guideId) this.subtitles.set(snapshot.revealedCharacters)
  }
  /** @param {boolean} open 是否进入剧情记录。 @returns {void} 回放中的模型和句内时钟一起冻结。 */
  setReadingLog(open) {
    this.player.setReadingLog(open)
    this.syncActorVisibility()
  }

  // 记录遮挡只停画布。页面后台才交给播放器的 setVisible，二者不能互相覆盖。
  setObscured(value, reason = 'history') {
    this.covers ??= new Set()
    if (value) this.covers.add(reason)
    else this.covers.delete(reason)
    value = this.covers.size > 0
    if (this.closed || !!this.obscured === value) return
    this.obscured = value
    if (value) this.localMotions.suspend()
    this.syncSignalTimer()
    this.syncActorVisibility()
    if (!value && this.visible) {
      if (this.light) this.setSceneLight(this.light)
      this.progress(this.player.getSnapshot())
      this.tick()
    }
  }

  // 全屏记录没有 Pixi 帧，只在播放期间独立取样，静止阅读时没有轮询。
  syncSignalTimer(current = this.player.getSnapshot().progress?.current) {
    const needed = this.obscured && this.visible && !this.closed && (current || this.audio)
    if (needed && !this.signalTimer) this.signalTimer = setInterval(() => this.tick(), 50)
    if (!needed && this.signalTimer) {
      clearInterval(this.signalTimer)
      this.signalTimer = null
    }
  }

  syncActorVisibility() {
    const playing =
      this.visible && !this.obscured && !(this.player.readingLog && this.player.mode === 'replay')
    for (const actor of this.actors) actor.surface?.setVisible(playing)
  }

  setVisible(visible) {
    if (this.visible === visible) return
    if (!visible) this.localMotions.suspend()
    else this.wakeStage()
    this.visible = visible
    for (const actor of this.actors) {
      actor.visible = visible
      actor.planKey = null
    }
    this.player.setVisible(visible)
    if (this.obscured) this.syncSignalTimer()
    this.syncActorVisibility()
    if (!visible) {
      this.actors.forEach((actor) => actor.clearThinkingMotion())
      this.actors.forEach((actor) => actor.clearTimedMotion())
      if (!this.player.independent) this.stopReplay()
      this.analyse(null)
    } else {
      this.progress(this.player.getSnapshot())
    }
  }
  moveActor(index, dx, dy, original) {
    const actor = this.actors[index]
    if (!actor?.surface?.model) return
    const ratio =
      (actor.surface.layoutScale || 1) *
      (this.element.getBoundingClientRect().width / this.element.clientWidth || 1)
    actor.applyLayout({
      ...original,
      offsetX: original.offsetX + dx / ratio,
      offsetY: original.offsetY + dy / ratio
    })
  }
  async saveFrame(index) {
    const actor = this.actors[index]
    const slot = this.slots?.[index]
    if (!this.dual || actor?.mobileLayouts || !actor?.modelKey || !slot || actor.awaitingModel)
      return
    const key = stageModelKey(slot.presentation)
    if (!slot.outfitKey || key !== actor.state.shownOutfitKey) return
    await this.client.conversations.patchSettings(this.chatId, {
      presentation: {
        frames: {
          [slot.id]: { [slot.outfitKey]: actor.layout() }
        }
      }
    })
  }
  retryModel(index) {
    const actor = index == null ? this.actors.find((item) => item.failedModel) : this.actors[index]
    actor?.retryModel()
  }
  zoom(factor, index = 0) {
    this.actors[index]?.zoom(factor)
  }
  resetLayout(index = 0) {
    this.actors[index]?.resetLayout()
  }
  dispose() {
    this.closed = true
    clearInterval(this.signalTimer)
    this.localMotions.dispose()
    if (this.noteActivity) {
      this.element.ownerDocument?.removeEventListener('wheel', this.wakeStage, true)
      this.element.removeEventListener('pointermove', this.wakeStage)
      this.element.ownerDocument?.defaultView?.removeEventListener('resize', this.wakeStage)
      this.element.ownerDocument?.removeEventListener('pointerdown', this.noteActivity, true)
      this.element.ownerDocument?.removeEventListener('keydown', this.noteActivity, true)
    }
    this.actors.forEach((actor) => actor.clearTimedMotion())
    this.stopReplay()
    this.epoch += 1
    this.actors
      .slice()
      .reverse()
      .forEach((actor) => actor.dispose())
    for (const actor of this.actors) actor.element?.remove()
    this.element?.removeEventListener('pointerdown', this.dragStart)
    this.element?.removeEventListener('pointermove', this.dragMove)
    this.element?.removeEventListener('pointerup', this.dragEnd)
    this.element?.removeEventListener('lostpointercapture', this.dragEnd)
    this.stopPlayer()
    this.player.close()
    void this.context?.close()
  }
}
