import { dialogueMarkdown } from '../../../shared/dialogue-markdown.js'
import { REPLY_LINE_PAUSE_MS } from '../../../shared/contracts/presentation.js'
import { optionalPlatform } from '../host/platform.js'
/** @typedef {import('./playback-contracts.js').PlaybackOptions} PlaybackOptions */
/** @typedef {import('../../../shared/contracts/presentation.js').SequenceSnapshot} SequenceSnapshot */
/** @typedef {import('../../../shared/contracts/presentation.js').GuideProgress} GuideProgress */
/** @typedef {{offsetMs: number, volume: number, recurring: boolean, silent?: boolean, getOffsetMs?: () => number}} PlayOptions 本次播放偏移与本地音量。 */
/**
 * @typedef {object} PlaybackOutput 音频/模型输出由宿主注入，可只实现支持的能力。
 * @property {(guide: import('../../../shared/contracts/presentation.js').Guide, options: PlayOptions) => void | Promise<void>} [play] 从给定偏移播放，不回报后端进度。
 * @property {() => void} [stop] 停止当前普通播放。
 * @property {(visible: boolean) => void} [setVisible] 隐藏时暂停本客户端全部音轨。
 * @property {(options: PlaybackOptions) => void} [setVolume] 更新本地总音量。
 * @property {(settings: import('../../../shared/contracts/presentation.js').BgmSettings, options: {volume: number}) => void | Promise<void>} [setBgm] 独立背景音轨。
 * @property {(volume: number) => void} [setBgmVolume] 已乘总音量的背景音量。
 * @property {() => void} [close] 释放全部输出资源。
 */
/** @typedef {Pick<GuideProgress, 'guideId' | 'guide' | 'durationMs' | 'elapsedMs' | 'recurring'>} LocalGuideProgress 本地回放无需伪造后端时标和运行身份。 */
/** @typedef {{scene: SequenceSnapshot['scene'], current: LocalGuideProgress | null, transition: LocalGuideProgress | null, holdDialoguePose?: boolean}} LocalProgress 实时或回放的共同展示材料。 */
/** @typedef {{progress: LocalProgress, receivedAt: number, frozenAt?: number}} PlaybackAnchor 记录收到快照时的本地单调时标，不要求两台机器时钟同步。 */
/**
 * @typedef {object} PlaybackSnapshot
 * @property {'live' | 'replay'} mode 本客户端播放模式。
 * @property {LocalProgress | null} progress 实时快照或本地回放材料。
 * @property {boolean} waiting 手动回放已停在句尾。
 * @property {number|null} manualPauseMs 手动句间已经等待的时间，持续到下一句真正开播。
 * @property {number} elapsedMs 按本地单调时钟推算的进度，受计划时长限制。
 * @property {number} revealedCharacters 字幕应显示的 Unicode 字符数。
 * @property {PlaybackOptions} playback 本地音量偏好。
 * @property {{code: string, message: string} | null} problem 仅影响本客户端的播放问题。
 * @property {boolean} liveAvailable 回放期间是否已有可恢复的实时快照。
 */
const PREFERENCES_KEY = 'playback'

/** 缺省、损坏或越界偏好统一恢复 100%，不继承其他客户端的音量。 */
function volume(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 1
}
/** 本地存储损坏不阻止播放器初始化，也不向后端请求音量。 */
function preferences(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(PREFERENCES_KEY) ?? 'null')
    return {
      volume: volume(saved?.volume),
      bgmVolume: volume(saved?.bgmVolume),
      muted: saved?.muted === true
    }
  } catch {
    return { volume: 1, bgmVolume: 1, muted: false }
  }
}

/**
 * 客户端从动播放控制器：根据后端锚点在本地计算字幕，独立回放不会写后端进度。
 * 输出适配器可由未来 React 舞台、桌宠或纯音频宿主注入；本文件不包含页面设计。
 */
export class Performance {
  /**
   * 绑定客户端订阅和本地输出，实例不拥有后端 sequence。
   * @param {object} [options] 本客户端能力。
   * @param {import('../backend/client.js').BackendClient} options.client 业务传输封装。
   * @param {Pick<Storage, 'getItem' | 'setItem'>} [options.storage] 当前客户端的偏好存储。
   * @param {EventTarget} [options.events] 接收同源页面偏好变更。
   * @param {() => number} [options.now] 本地毫秒单调时钟。
   * @param {PlaybackOutput | null} [options.output] 无 UI 的音频或模型适配器。
   */
  constructor({
    client,
    storage = optionalPlatform()?.preferences.device,
    events = globalThis,
    now = () => performance.now(),
    output = null
  } = {}) {
    Object.assign(this, { client, storage, events, now, output })
    this.options = preferences(storage)
    this.listeners = new Set()
    this.mode = 'live'
    /** @type {PlaybackAnchor | null} 回放中也持续更新的实时位置。 */
    this.latest = null
    /** @type {PlaybackAnchor | null} 当前展示所用锚点，可与 latest 独立。 */
    this.anchor = null
    this.stopObserving = null
    this.storyCaptions = false
    this.autoReplay = true
    this.readingLog = false
    /** @type {{materials: import('../../../shared/contracts/presentation.js').ReplayMaterials, silent: boolean, index: number, phase: 'selecting'|'loading'|'playing'|'waiting'|'gap', refresh: Promise<object|null>|null, revealed: boolean, offsetMs?: number, deadline?: number, remaining?: number, manualPauseStartedAt?: number, turnId?: string, complete?: boolean, requested?: boolean, loaded?: boolean, signature?: string|null}|null} 句间停顿和句内时钟各自保留剩余时间。 */
    this.replaySession = null
    this.replayTimer = null
    this.replayEnded = null
    this.closed = false
    this.playingId = null
    this.playEpoch = 0
    this.visible = true
    this.storageListener = (event) => {
      if (event.key === PREFERENCES_KEY || event.key === null) {
        this.options = preferences(this.storage)
        this.applyVolume()
        this.publish()
      }
    }
    events?.addEventListener?.('storage', this.storageListener)
    this.offlineStore = optionalPlatform()?.offline
    if (this.offlineStore)
      this.stopConnection = client?.observeConnection?.(({ connected }) => {
        this.disconnected = !connected
        this.scheduleContinuation()
      })
    this.stopSettings = client?.settings?.observe?.((settings) => this.setBgm(settings.bgm))
  }
  /** 静音只压低输出，保留原音量和演出时钟，解除时接着当前进度播放。 */
  get outputVolume() {
    return this.options.muted ? 0 : this.options.volume
  }
  get bgmOutputVolume() {
    return this.readingLog ? 0 : this.outputVolume * this.options.bgmVolume
  }
  /** BGM 相对音量叠乘总音量，不改共享曲目设置。 */
  applyVolume() {
    this.output?.setVolume?.({ ...this.options, volume: this.outputVolume })
    this.output?.setBgmVolume?.(this.bgmOutputVolume)
  }
  /**
   * 应用共享 BGM 曲目，实际音量只取本地偏好。
   * @param {import('../../../shared/contracts/presentation.js').BgmSettings} settings 曲目、开关和循环偏好。
   * @returns {void} 输出失败仅发布本地问题。
   */
  setBgm(settings) {
    this.bgm = structuredClone(settings)
    Promise.resolve(
      this.output?.setBgm?.(settings, {
        volume: this.bgmOutputVolume
      })
    ).catch((error) => {
      this.localProblem = { code: 'bgm_failed', message: error.message }
      this.publish()
    })
  }
  /**
   * 读取当前客户端的播放偏好。
   * @returns {PlaybackOptions} 总音量与 BGM 相对音量，缺省均为 100%。
   */
  getPlaybackOptions() {
    return { ...this.options }
  }
  /**
   * 持久保存本地音量并更新当前输出。
   * @param {Partial<PlaybackOptions>} options 当前设备变更的播放偏好。
   * @returns {void} 不发送后端请求。
   */
  setPlaybackOptions(options) {
    const next = { ...this.options, ...options }
    this.options = {
      volume: volume(next.volume),
      bgmVolume: volume(next.bgmVolume),
      muted: next.muted === true
    }
    // 即使浏览器拒绝写入本地存储，也必须立即响应静音。
    this.applyVolume()
    this.publish()
    try {
      this.storage?.setItem(PREFERENCES_KEY, JSON.stringify(this.options))
    } catch (error) {
      console.error('保存本机播放偏好失败', error)
    }
  }
  /**
   * 订阅当前客户端要展示的后端计划。
   * @param {string} sequenceId 要跟随的后端计划。
   * @param {boolean} [preserveReplay] 同一会话从本机副本恢复时保留回放位置。
   * @returns {void} 切换订阅不影响其他客户端。
   */
  follow(sequenceId, preserveReplay = false) {
    this.stopObserving?.()
    clearTimeout(this.continuation)
    const epoch = (this.followEpoch = (this.followEpoch ?? 0) + 1)
    this.sequenceId = sequenceId
    this.latest = null
    if (!preserveReplay) {
      this.finishedTurn = null
      this.resumeLive()
    }
    if (!sequenceId) return
    this.stopObserving = this.client.performance.observe(sequenceId, (update) => {
      if (this.closed || this.sequenceId !== sequenceId || epoch !== this.followEpoch) return
      let progress = update.snapshot ?? update
      if (
        this.suppressScript &&
        progress.scene?.slots?.some((slot) => slot.supportsInward !== undefined)
      )
        progress = { ...progress, current: null, transition: null, holdDialoguePose: false }
      clearTimeout(this.continuation)
      this.latest = { progress, receivedAt: this.now() }
      if (progress.upcoming?.length && this.offlineStore) {
        const ids = progress.upcoming.map((entry) => entry.guide.audio?.asset?.id).filter(Boolean)
        if (ids.length)
          void this.offlineStore.prefetch([...new Set(ids)].map((id) => ({ id, voice: true })))
      }
      if (this.mode === 'live') {
        this.adopt(this.latest)
        if (this.independent) this.captureStory()
      } else this.publish()
    })
  }
  // 仅延伸本次订阅收到的连续片段。电脑发来新锚点后按 guideId 校时，不重启同一句音频。
  scheduleContinuation() {
    clearTimeout(this.continuation)
    const source = this.latest
    const current = source?.progress.current
    if (
      !this.disconnected ||
      !current ||
      !source.progress.upcoming?.length ||
      this.closed ||
      this.mode !== 'live' ||
      this.independent ||
      this.readingLog ||
      !this.visible
    )
      return
    const next = source.progress.upcoming[0]
    const delay = next.startMs - current.elapsedMs - (this.now() - source.receivedAt)
    this.continuation = setTimeout(
      async () => {
        if (source !== this.latest || this.closed || !this.disconnected) return
        const audio = next.guide.audio?.asset
        const required = [
          audio,
          ...(source.progress.scene?.slots ?? []).map((slot) => slot.presentation?.model)
        ].filter(Boolean)
        const ready = await Promise.all(
          required.map((asset) => this.offlineStore.available(asset).catch(() => false))
        )
        if (ready.includes(false)) return
        if (
          source !== this.latest ||
          this.closed ||
          !this.disconnected ||
          this.mode !== 'live' ||
          this.independent ||
          this.readingLog ||
          !this.visible
        )
          return
        const receivedAt = source.receivedAt + next.startMs - current.elapsedMs
        const upcoming = source.progress.upcoming
          .slice(1)
          .map((item) => ({ ...item, startMs: item.startMs - next.startMs }))
        this.latest = {
          receivedAt,
          progress: { ...source.progress, current: { ...next, elapsedMs: 0 }, upcoming }
        }
        this.adopt(this.latest)
        this.scheduleContinuation()
      },
      Math.max(0, delay)
    )
  }

  /** @param {boolean} enabled 仅手机剧情使用独立阅读位置。
   * @param {object|null} snapshot 当前会话，聊天与演出订阅可能先后到达。
   * @returns {void} 已经开始的句子接管原有声音和时间，不重播。 */
  readStory(enabled, snapshot) {
    this.independent = enabled
    this.storySnapshot = enabled ? snapshot : null
    if (!enabled) {
      const wasAhead = this.finishedTurn
      this.finishedTurn = null
      if (this.backgroundPause) {
        this.backgroundPause = false
        this.setReadingLog(false)
      }
      if (wasAhead || this.replaySession?.turnId) this.resumeLive()
      return
    }
    if (this.mode === 'live') this.captureStory()
    else if (this.replaySession?.turnId) this.extendStory()
  }

  captureStory() {
    const current = this.latest?.progress.current
    const turnId = current?.guide.lineRef?.turnId
    if (
      !turnId ||
      turnId === this.finishedTurn ||
      !this.visible ||
      this.readingLog ||
      !this.storySnapshot
    )
      return
    const { scene, defaultPerformances } = this.latest.progress
    this.mode = 'replay'
    this.replaySession = {
      turnId,
      index: 0,
      phase: 'playing',
      revealed: false,
      silent: false,
      materials: { scene, defaultPerformances, guides: [current.guide] }
    }
    const remaining = Math.max(0, current.durationMs - this.getSnapshot().elapsedMs)
    this.replayTimer = setTimeout(() => this.finishReplayGuide(), remaining)
    this.extendStory()
  }

  // Sequence 会移除已经播完的 Guide。按存档引用定位当前句，只替换还未展示的后缀。
  extendStory() {
    const session = this.replaySession
    const snapshot = this.storySnapshot
    if (!snapshot || !session?.turnId) return
    const turnId = session.turnId
    const turn = snapshot.chat.turns.find((t) => t.id === turnId)
    if (!turn) {
      if (session.loaded) this.resumeLive()
      return
    }
    const signature = JSON.stringify([
      snapshot.history.hash,
      snapshot.synthesizingLines,
      snapshot.activeTurnId
    ])
    if (signature === session.signature) return
    session.signature = signature
    const target = { kind: 'turn', turnId }
    void this.client.conversations
      .getReplayMaterials(snapshot.chat.id, target)
      .then(({ guides }) => {
        if (this.replaySession !== session || session.signature !== signature) return
        const current = session.materials.guides[session.index].lineRef
        const at = guides.findIndex(
          ({ lineRef: ref }) =>
            ref?.lineId === current.lineId &&
            ref.turnId === current.turnId &&
            ref.messageId === current.messageId &&
            ref.partId === current.partId
        )
        if (at < 0) {
          if (snapshot.activeTurnId !== turnId) this.resumeLive()
          return
        }
        session.loaded = true
        const pending = new Set(snapshot.synthesizingLines)
        const ready = []
        for (const guide of guides.slice(at + 1)) {
          if (pending.has(guide.lineRef.lineId)) break
          ready.push(guide)
        }
        session.materials.guides.splice(session.index + 1, Infinity, ...ready)
        session.complete = snapshot.activeTurnId !== turnId
        if (
          session.phase === 'waiting' &&
          (session.requested || this.autoReplay) &&
          !this.readingLog
        )
          void this.nextReplayGuide()
        else if (
          !this.readingLog &&
          session.phase === 'waiting' &&
          session.complete &&
          !ready.length
        )
          this.finishStory()
      })
      .catch(() => {
        if (this.replaySession !== session || session.signature !== signature) return
        session.signature = null
        if (snapshot.activeTurnId !== turnId) this.resumeLive()
      })
  }

  /** @returns {boolean} 翻动长台词前应先让本句文字全部出现。 */
  captionComplete() {
    const { progress, revealedCharacters } = this.getSnapshot()
    return (
      !!progress?.current &&
      revealedCharacters >= dialogueMarkdown(progress.current.guide.text).count
    )
  }

  /** 相同 guide 的新锚点只校准字幕，不重复启动音频；其他客户端的播放状态不参与判断。 */
  adopt(latest) {
    // 手机先读完一轮时，后端仍可能在播放这一轮前面的台词。
    const { current: live, transition } = latest.progress
    if (this.finishedTurn && (live ?? transition)?.guide.lineRef?.turnId === this.finishedTurn) {
      this.publish()
      return
    }
    this.anchor = latest
    if (!this.visible || this.readingLog) {
      this.publish()
      return
    }
    const current = latest.progress.current ?? latest.progress.transition
    const id = current?.guideId ?? null
    if (this.playingId !== id) {
      this.playingId = id
      this.playEpoch += 1
      const epoch = this.playEpoch
      this.output?.stop?.()
      const offsetMs = this.getSnapshot().elapsedMs
      if (current && (!current.guide.audio || offsetMs < current.guide.audio.durationMs))
        Promise.resolve(
          this.output?.play?.(current.guide, {
            offsetMs,
            // 资源加载本身可能跨过语音终点，播放前按同一个句内时钟重新取偏移。
            getOffsetMs: () => this.getSnapshot().elapsedMs,
            volume: this.outputVolume,
            recurring: current.recurring
          })
        ).catch((error) => {
          if (epoch !== this.playEpoch) return
          this.localProblem = { code: 'playback_failed', message: error.message }
          this.publish()
        })
    }
    this.publish()
  }
  /** @param {boolean} visible 窗口可见状态。 @returns {void} 隐藏时保持最新锚点，恢复从当前进度播放。 */
  setVisible(visible) {
    if (this.visible === visible) return
    this.visible = visible
    this.playEpoch += 1
    this.playingId = null
    this.output?.stop?.()
    this.output?.setVisible?.(visible)
    if (visible && this.backgroundPause) {
      this.backgroundPause = false
      this.setReadingLog(false)
      return
    }
    if (this.independent && this.replaySession) {
      // 手机短暂切后台时复用记录页的暂停逻辑，用户已经打开记录时不替其关闭。
      if (!visible && !this.readingLog) {
        this.backgroundPause = true
        this.setReadingLog(true)
      }
      return
    }
    if (!visible && this.mode === 'replay') this.resumeLive()
    else if (visible && this.latest) {
      this.adopt(this.latest)
      if (this.independent) this.captureStory()
    }
  }
  /**
   * 按时间锚点推算当前本地播放与字幕位置。
   * @returns {PlaybackSnapshot} 调用方可在动画帧读取，不产生网络通信。
   */
  getSnapshot() {
    const progress = this.anchor?.progress ?? null
    const current = progress?.current ?? progress?.transition
    let elapsedMs = 0
    let revealedCharacters = 0
    if (current) {
      elapsedMs = Math.min(
        current.durationMs,
        Math.max(
          0,
          current.elapsedMs + (this.anchor.frozenAt ?? this.now()) - this.anchor.receivedAt
        )
      )
      const total = dialogueMarkdown(current.guide.text).count
      const subtitleDurationMs = current.guide.subtitleDurationMs ?? current.durationMs
      revealedCharacters =
        subtitleDurationMs > 0
          ? Math.min(total, Math.floor((total * elapsedMs) / subtitleDurationMs))
          : total
      // 剧情字幕按阅读速度出现，语音、动作和换句仍使用完整的演出时钟。
      if (this.storyCaptions) {
        const readingProgress = 1 + Math.floor(elapsedMs / 30)
        revealedCharacters = Math.min(total, Math.max(revealedCharacters, readingProgress))
      }
    }
    if (current && this.replaySession?.revealed)
      revealedCharacters = dialogueMarkdown(current.guide.text).count
    const manualPauseStartedAt = this.replaySession?.manualPauseStartedAt
    return {
      waiting: this.replaySession?.phase === 'waiting',
      manualPauseMs: manualPauseStartedAt === undefined ? null : this.now() - manualPauseStartedAt,
      mode: this.mode,
      progress,
      elapsedMs,
      revealedCharacters,
      playback: { ...this.options },
      problem: this.localProblem ?? null,
      liveAvailable: this.mode === 'replay' && Boolean(this.latest)
    }
  }
  /**
   * 观察本地播放状态变化；连续字幕位置由 getSnapshot 本地计算。
   * @param {(snapshot: PlaybackSnapshot) => void} listener 接收本地状态。
   * @returns {() => void} 取消观察，不停止播放。
   */
  observe(listener) {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => this.listeners.delete(listener)
  }
  /** 仅通知当前客户端；输出或监听异常不反馈到后端演出时钟。 */
  publish() {
    for (const listener of this.listeners) {
      try {
        listener(this.getSnapshot())
      } catch {
        /* 播放不受单个展示监听影响。 */
      }
    }
  }
  /**
   * 用历史材料启动本地回放；继续接收实时快照但不自动打断回放。
   * @param {import('../../../shared/contracts/presentation.js').ReplayMaterials} materials 已保存的材料，不隐式重合成。
   * @param {{kind?: 'turn'|'line', silent?: boolean, onEnd?: () => void}} [options] 回放范围、本地静音与结束通知。
   * @returns {void} 回放计时与后端 Turn 生命周期独立。
   */
  replay(materials, { kind = 'turn', silent = false, onEnd = null } = {}) {
    if (this.replaySession?.turnId) {
      clearTimeout(this.replayTimer)
      this.playEpoch++
    } else if (this.mode === 'replay') this.resumeLive()
    this.mode = 'replay'
    this.replayEnded = onEnd
    if (!this.readingLog) this.output?.stop?.()
    this.playingId = null
    this.anchor = {
      receivedAt: this.now(),
      progress: {
        scene: materials.scene,
        defaultPerformances: materials.defaultPerformances,
        current: null,
        transition: null
      }
    }
    this.replaySession = {
      materials,
      silent,
      index: -1,
      phase: 'selecting',
      refresh: null,
      revealed: false
    }
    if (kind === 'turn' && this.storyCaptions && this.autoReplay && materials.guides.length)
      this.scheduleReplayGap(REPLY_LINE_PAUSE_MS)
    else void this.nextReplayGuide()
  }

  /** 保留整场统一的位置；重新取朝向材料时只在下一句采用。 */
  async nextReplayGuide() {
    const session = this.replaySession
    if (!session || this.closed) return
    clearTimeout(this.replayTimer)
    session.phase = 'selecting'
    while (session.refresh) {
      const pending = session.refresh
      const replacement = await pending
      if (session !== this.replaySession || this.closed) return
      if (pending !== session.refresh) continue
      session.refresh = null
      if (replacement) session.materials = replacement
    }
    if (session.turnId && !session.complete && !session.materials.guides[session.index + 1]) {
      session.requested = true
      session.revealed = true
      this.waitForReplayAdvance()
      this.publish()
      return
    }
    session.requested = false
    session.index += 1
    if (!session.materials.guides[session.index]) return this.finishStory()
    session.revealed = false
    this.startReplayVoice(0)
  }

  /** 先等待声音启动，再从指定偏移恢复字幕、口型与句尾计时。 */
  startReplayVoice(offsetMs) {
    const session = this.replaySession
    const { materials, index } = session
    const guide = materials.guides[index]
    const epoch = ++this.playEpoch
    session.phase = 'loading'
    session.offsetMs = offsetMs
    if (this.readingLog) return
    const show = (audioMs) => {
      if (epoch !== this.playEpoch || this.closed || session !== this.replaySession) return
      const scene = materials.scenes?.findLast((entry) => entry.start <= index) ?? materials
      const readingMs = Math.max(800, dialogueMarkdown(guide.text).visibleCount * 80)
      const durationMs = Math.max(
        guide.subtitleDurationMs ?? audioMs ?? readingMs,
        guide.motionDurationMs ?? 0,
        audioMs ?? 0
      )
      this.playingId = 'replay:' + index
      this.anchor = {
        receivedAt: this.now(),
        progress: {
          scene: scene.scene,
          defaultPerformances: scene.defaultPerformances,
          transition: null,
          current: {
            guideId: this.playingId,
            guide,
            durationMs,
            elapsedMs: offsetMs,
            recurring: false
          }
        }
      }
      session.phase = 'playing'
      session.manualPauseStartedAt = undefined
      this.replayTimer = setTimeout(
        () => this.finishReplayGuide(),
        Math.max(0, durationMs - offsetMs)
      )
      this.publish()
    }
    if (guide.audio && offsetMs < guide.audio.durationMs && !session.silent && this.output?.play) {
      Promise.resolve(
        this.output.play(guide, { offsetMs, volume: this.outputVolume, recurring: false })
      ).then(
        () => show(guide.audio.durationMs),
        () => show(null)
      )
    } else show(guide.audio?.durationMs)
  }

  // 本轮读完后仍接收最新位置，直到退出剧情或下一轮开始才重新跟随。
  finishStory() {
    if (this.replaySession?.turnId) {
      this.finishedTurn = this.replaySession.turnId
      this.anchor = {
        ...this.anchor,
        frozenAt: this.anchor.receivedAt + this.anchor.progress.current.durationMs
      }
    }
    this.resumeLive()
  }

  finishReplayGuide() {
    const session = this.replaySession
    this.output?.stop?.()
    const next = session.materials.guides[session.index + 1]
    if (!next && (!session.turnId || session.complete)) return this.finishStory()
    session.revealed = true
    if (this.autoReplay && next) this.scheduleReplayGap(next.pauseBeforeMs ?? 0)
    else {
      this.waitForReplayAdvance()
      this.publish()
    }
  }

  waitForReplayAdvance() {
    // 在开场停顿里切换到手动时直接开播首句，只有播过的台词才需要点击翻页。
    if (this.replaySession.index < 0) return void this.nextReplayGuide()
    this.replaySession.phase = 'waiting'
    this.replaySession.manualPauseStartedAt = this.now()
  }

  scheduleReplayGap(ms) {
    if (ms <= 0) return void this.nextReplayGuide()
    this.replaySession.phase = 'gap'
    if (this.readingLog) {
      this.replaySession.remaining = ms
      return
    }
    this.replaySession.deadline = this.now() + ms
    this.replayTimer = setTimeout(() => void this.nextReplayGuide(), ms)
  }

  /** @param {boolean} enabled 当前布局是否使用剧情字幕。 @returns {void} 切换时沿用同一句的时间位置。 */
  setStoryCaptions(enabled) {
    if (this.storyCaptions === enabled) return
    this.storyCaptions = enabled
    this.publish()
  }

  /** @param {boolean} automatic 是否自动推进整轮回放。 @returns {void} 已停在句尾时立即响应。 */
  setReplayAuto(automatic) {
    this.autoReplay = automatic
    if (this.readingLog) return
    const phase = this.replaySession?.phase
    if (automatic && phase === 'waiting') void this.nextReplayGuide()
    if (!automatic && phase === 'gap') {
      clearTimeout(this.replayTimer)
      this.waitForReplayAdvance()
      this.publish()
    }
  }

  /** @param {boolean} [allowAuto] 手机自动阅读也可点按。 @returns {void} 先补全字，再按需切断语音并翻句。 */
  advanceReplay(allowAuto = false) {
    const session = this.replaySession
    if (!session || (this.autoReplay && !allowAuto) || this.readingLog) return
    if (allowAuto && session.phase === 'gap') return void this.nextReplayGuide()
    if (session.phase === 'waiting') return void this.nextReplayGuide()
    if (session.phase !== 'playing') return
    const { progress, revealedCharacters } = this.getSnapshot()
    if (revealedCharacters < dialogueMarkdown(progress.current.guide.text).count) {
      session.revealed = true
      this.publish()
    } else {
      this.output?.stop?.()
      void this.nextReplayGuide()
    }
  }

  /** @param {boolean} open 剧情记录是否覆盖舞台。 @returns {void} 本地回放冻结，实时计划继续接收。 */
  setReadingLog(open) {
    if (open === this.readingLog) return
    this.readingLog = open
    const session = this.replaySession
    this.output?.setBgmVolume?.(this.bgmOutputVolume)
    this.playEpoch += 1
    this.playingId = null
    this.output?.stop?.()
    if (open) {
      clearTimeout(this.replayTimer)
      if (session?.phase === 'playing') session.offsetMs = this.getSnapshot().elapsedMs
      if (session?.phase === 'gap') session.remaining = Math.max(0, session.deadline - this.now())
      if (session && this.anchor) this.anchor.frozenAt = this.now()
    } else if (!session) {
      if (this.latest) this.adopt(this.latest)
      if (this.independent) this.captureStory()
    } else if (session.phase === 'gap') {
      if (this.autoReplay) this.scheduleReplayGap(session.remaining)
      else this.waitForReplayAdvance()
    } else if (session.phase === 'waiting') {
      if (this.autoReplay || session.requested) void this.nextReplayGuide()
    } else if (session.phase !== 'selecting') this.startReplayVoice(session.offsetMs)
    this.publish()
  }
  /** 当前句沿用已开播材料，下一句开始前采用新朝向。 */
  refreshReplay(load) {
    if (this.replaySession)
      this.replaySession.refresh = Promise.resolve()
        .then(load)
        .catch((error) => {
          this.localProblem = { code: 'replay_refresh_failed', message: error.message }
          this.publish()
          return null
        })
  }

  /**
   * 回到最新后端计划；不重启或修改后端 sequence。
   * @returns {void} 丢弃本地回放锚点。
   */
  resumeLive() {
    const onEnd = this.replayEnded
    this.replayEnded = null
    this.replaySession = null
    this.mode = 'live'
    clearTimeout(this.replayTimer)
    this.playEpoch += 1
    this.playingId = null
    if (!this.readingLog) this.output?.stop?.()
    if (this.latest) this.adopt(this.latest)
    else {
      this.anchor = null
      this.publish()
    }
    onEnd?.()
  }
  /**
   * 手动发送仅在后端确认受理后退出本地回放；失败保留当前回放。
   * @param {string} chatId 目标对话。
   * @param {import('../../../shared/contracts/conversation.js').UserSubmission} submission 用户输入。
   * @param {import('../../../shared/contracts/settings.js').TurnOptions} options 本轮覆盖值与稳定业务请求身份。
   * @param {string} expectedHistory 点击发送时的历史指纹。
   * @returns {Promise<string>} 后端已受理的 Turn 身份。
   */
  async createTurn(chatId, submission, options, expectedHistory) {
    const turnId = await this.client.conversations.createTurn(
      chatId,
      submission,
      options,
      expectedHistory
    )
    this.resumeLive()
    return turnId
  }
  /**
   * 释放本地播放与订阅，不停止后端对话。
   * @returns {void} 本地输出、计时器和监听已释放。
   */
  close() {
    this.closed = true
    this.playEpoch += 1
    clearTimeout(this.replayTimer)
    this.stopObserving?.()
    this.stopSettings?.()
    clearTimeout(this.continuation)
    this.stopConnection?.()
    this.output?.close?.()
    this.output?.stop?.()
    this.events?.removeEventListener?.('storage', this.storageListener)
    this.listeners.clear()
  }
}
