import { randomUuid } from '../../host/random.js'
import {
  applyToolSelection,
  defaultToolNames,
  webConflict
} from '../../../../shared/tool-options.js'
import { AttachmentDraft } from './attachments.js'
import { optionalPlatform } from '../../host/platform.js'
import { slashCommandQuery, unescapeSlashMessage } from '../chat/slash-command.js'
import { diagnosticCommandQuery, unescapeDiagnosticMessage } from '../chat/diagnostic-command.js'

/** @typedef {{characterId: string|null, chatId: string|null, tab: 'single-character'|'scripted-dialogue'}} HomeTarget 稳定导航身份，与尚未创建的聊天草稿分离。 */
/** @typedef {{connectionId: string, modelId: string}} ModelSelection 连接与模型的配对标识。 */
/** @typedef {{formId: string, model: import('../../../../shared/contracts/characters.js').CharacterModel | null}} DraftOutfit 尚未建立对话时选中的舞台服装。 */
/** @typedef {{text: string, pending: boolean, intent: object|null, chatId?: string, model?: ModelSelection|null, outfit?: DraftOutfit|null, userPersonaId?: string|null, speechEnabled?: boolean, savingModel?: boolean, savingReplyVoice?: boolean}} InputSession 单次应用内的草稿和可重试发送意图。 */
/**
 * @typedef {object} HomeState 页面只读快照；草稿不写入导航存储。
 * @property {boolean} loading 初次读取尚未完成。
 * @property {object[]} characters 正式角色目录摘要。
 * @property {import('../../../../shared/contracts/persona.js').UserPersonaSummary[]} personas 可供新对话使用的身份。
 * @property {string|null} personaProblem 最近读取身份目录时发生的问题。
 * @property {import('../../../../shared/contracts/conversation.js').ChatSummary[]} chats 正式对话列表。
 * @property {Record<string, 'generation' | 'speech' | 'presentation'>} activeChats 后端处于首次生成运行态的对话及阶段。
 * @property {string[]} pendingChatIds 正在等待发送受理的已有对话 ID。
 * @property {string[]} pendingCharacterIds 正在等待首轮新建对话受理的角色 ID。
 * @property {HomeTarget} target 当前导航身份。
 * @property {import('../../../../shared/contracts/conversation.js').ConversationSnapshot|null} snapshot 当前对话的权威观察快照。
 * @property {import('../../../../shared/contracts/conversation.js').StagePreview|null} restoredStage 首次恢复时已提交的舞台内容。
 * @property {import('../../../../shared/contracts/settings.js').GlobalSettings|null} settings 全局设置。
 * @property {import('../../../../shared/contracts/models.js').ConnectionDefinition[]} connections 不含凭据的连接目录。
 * @property {import('../../../../shared/contracts/notices.js').Notice[]} notices 按持久顺序排列的通知。
 * @property {Array<{id:string,title:string,text:string,files:string[],edit:boolean}>} recoveredDrafts 仅本窗口可取回的草稿。
 * @property {string} draft 当前输入会话文本。
 * @property {import('../../../../shared/contracts/common.js').AssetRef|null} draftBackground 草稿中选择的背景。
 * @property {DraftOutfit|null} draftOutfit 新对话暂选的服装，首轮受理时交给正式对话。
 * @property {boolean} sending 正在等待本次发送的受理结果。
 * @property {string|null} problem 可展示的命令错误。
 */
const NAVIGATION_KEY = 'navigation'
const DRAFT_PREFIX = 'dsakiko.home.draft.v1.'
const RECENT_MODEL_KEY = 'recentModel'

/** @param {HomeTarget} target 导航目标。 @returns {string} 草稿身份，不依赖展示名称。 */
export function inputKey(target) {
  if (target.chatId) return 'chat:' + target.chatId
  if (target.tab === 'scripted-dialogue') return 'new-theatre'
  return 'new:' + target.characterId
}

/** 主页业务状态，负责命令身份和迟到结果隔离；不包含 React、模型 SDK 或声音。 */
export class HomeFlow {
  /** @param {import('../../backend/client.js').BackendClient} client 应用共享的业务连接。 @param {{storage?: Pick<Storage, 'getItem' | 'setItem'>, draftStorage?: Storage|null, randomId?: () => string}} options 导航存储和命令身份。 */
  constructor(
    client,
    {
      storage = optionalPlatform()?.preferences.backend,
      draftStorage = optionalPlatform()?.drafts ?? optionalPlatform()?.session,
      randomId = () => randomUuid()
    } = {}
  ) {
    Object.assign(this, { client, storage, draftStorage, randomId })
    this.listeners = new Set()
    this.inputs = new Map()
    /** @type {Map<string, HomeTarget>} 空会话同样有确定的角色身份。 */
    this.tabTargets = new Map()
    this.recoveries = new Map()
    this.activeEdits = new Map()
    this.epoch = 0
    this.refreshEpoch = 0
    this.connectionEpoch = 0
    this.personaEpoch = 0
    this.chatListEpoch = 0
    this.mountEpoch = 0
    /** @type {HomeState} */
    this.state = {
      loading: true,
      characters: [],
      personas: [],
      personaProblem: null,
      chats: [],
      activeChats: {},
      pendingChatIds: [],
      recoveredDrafts: [],
      pendingCharacterIds: [],
      target: { characterId: null, chatId: null, tab: 'single-character' },
      snapshot: null,
      restoredStage: null,
      settings: null,
      connections: [],
      builtinConnection: false,
      draftModel: null,
      notices: [],
      draft: '',
      draftOutfit: null,
      draftBackground: null,
      sending: false,
      problem: null
    }
  }
  getSnapshot = () => this.state
  subscribe = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  update(value) {
    if (this.closed) return
    this.state = { ...this.state, ...value }
    for (const listener of this.listeners) listener()
  }
  /** 订阅和保存响应共用一个版本检查。 */
  acceptSettings(settings) {
    if (settings && !(settings.revision < this.state.settings?.revision)) this.update({ settings })
  }
  async saveSpeechSetting(field, value) {
    const saved = await this.client.settings.update({ speech: { [field]: value } })
    this.acceptSettings(saved)
  }
  async mount() {
    // StrictMode 会清理后复用同一实例；恢复可用状态，同时隔离上次挂载未完成的查询。
    this.closed = false
    const epoch = ++this.mountEpoch
    try {
      let target
      try {
        target = JSON.parse(this.storage?.getItem(NAVIGATION_KEY) ?? 'null')
      } catch {
        /* 损坏的导航不影响正式数据。 */
      }
      try {
        const other = JSON.parse(this.storage?.getItem('otherNavigation') ?? 'null')
        if (
          other &&
          other.tab !== target?.tab &&
          ['single-character', 'scripted-dialogue'].includes(other.tab)
        )
          this.tabTargets.set(other.tab, other)
      } catch {
        /* 另一个页签失效不影响当前会话。 */
      }
      // 存档舞台、完整对话和主页目录并行恢复。
      if (
        typeof target?.chatId === 'string' &&
        target.chatId &&
        ['single-character', 'scripted-dialogue'].includes(target.tab)
      ) {
        this.select(target, { restoreStage: true })
      }
      const restoredEpoch = this.epoch
      await this.refresh()
      if (this.closed || epoch !== this.mountEpoch) return
      const first =
        this.state.characters.find((role) => role.id === 'sakiko') ?? this.state.characters[0]
      if (!target)
        target = { characterId: first?.id ?? null, chatId: null, tab: 'single-character' }
      if (
        target.chatId &&
        !this.state.chats.some((chat) => chat.id === target.chatId && !chat.offlineMissing)
      )
        target = { ...target, chatId: null }
      if (!target.chatId && !this.state.characters.some((role) => role.id === target.characterId))
        target.characterId = first?.id ?? null
      if (!['single-character', 'scripted-dialogue'].includes(target.tab))
        target.tab = 'single-character'
      if (this.epoch === restoredEpoch && this.state.target !== target) this.select(target)
      this.stops = [
        this.client.settings.observe((settings) => this.acceptSettings(settings)),
        this.client.settings.observeConnections?.(
          () =>
            void this.refreshConnections().catch((error) => this.update({ problem: error.message }))
        ) ?? (() => {}),
        this.client.interactions?.observe?.((data) =>
          this.update({ questions: data.pending ?? [] })
        ) ?? (() => {}),
        this.client.notices.observe((snapshot) => this.update({ notices: snapshot.notices })),
        this.client.conversations.observeActivity?.((snapshot) =>
          this.update({ activeChats: snapshot?.chats ?? {} })
        ) ?? (() => {}),
        this.client.observe('chat-previews', null, (event) => {
          if (event?.deletedId) this.forgetChats([event.deletedId])
          void this.refreshChats().catch((error) => this.update({ problem: error.message }))
        }),
        this.client.observe(
          'characters',
          null,
          () => void this.refresh().catch((error) => this.update({ problem: error.message }))
        )
      ]
      this.update({ loading: false })
    } catch (error) {
      if (epoch === this.mountEpoch) this.update({ loading: false, problem: error.message })
    }
  }
  async restoreStage(chatId, epoch) {
    try {
      const preview = await this.client.conversations.getStagePreview(chatId)
      // 快照可能已包含更新的选择，切换对话也会使先前的读取失效。
      if (epoch === this.epoch && !this.state.snapshot) this.update({ restoredStage: preview })
    } catch {
      // 预读失败时，完整快照仍可恢复舞台。
    }
  }
  async refresh() {
    const epoch = ++this.refreshEpoch
    void this.refreshPersonas()
    const observingSettings = Boolean(this.stops)
    const [characters, settings] = await Promise.all([
      this.client.characters.list(),
      this.client.settings.get(),
      this.refreshConnections(),
      this.refreshChats()
    ])
    if (epoch === this.refreshEpoch) {
      const next = { characters }
      // 后续列表刷新不以一次 HTTP 查询覆盖已在观察的设置快照。
      if (!observingSettings && !this.stops) next.settings = settings
      for (const character of characters) {
        const draft = this.inputs.get('new:' + character.id)
        if (!draft || !character.forms) continue
        const ids = new Set(character.forms.map((item) => item.id))
        for (const id of Object.keys(draft.outfits ?? {}))
          if (!ids.has(id)) delete draft.outfits[id]
        if (draft.outfit && !ids.has(draft.outfit.formId)) {
          draft.outfit = null
          if (!this.state.target.chatId && this.state.target.characterId === character.id)
            next.draftOutfit = null
        }
      }
      this.update(next)
    }
  }
  /** 目录刷新和角色刷新可以同时发生，只有最新一次目录查询能更新模型选项。 */
  async refreshConnections() {
    const epoch = ++this.connectionEpoch
    const [connections, availability] = await Promise.all([
      this.client.settings.listConnections(),
      this.client.settings.connectionAvailability?.()
    ])
    if (this.closed || epoch !== this.connectionEpoch) return
    this.update({
      connections: connections.filter((item) => item.id !== 'builtin-up'),
      builtinConnection:
        availability?.builtin ?? connections.some((item) => item.id === 'builtin-up'),
      reasoningModels: []
    })
    void this.loadReasoningModels(epoch)
  }
  async refreshChats() {
    const epoch = ++this.chatListEpoch
    const chats = await this.client.conversations.listChats()
    if (epoch !== this.chatListEpoch || this.closed) return
    // 初次订阅和重连都会取完整目录。只用成功返回的目录核对原先已知的聊天。
    const available = new Set(chats.map((c) => c.id))
    const missing = this.state.chats.filter((c) => !available.has(c.id)).map((c) => c.id)
    if (missing.length) this.forgetChats(missing, chats)
    else this.update({ chats })
  }
  /** 刷新可选身份。只有目录读取成功，才可清除已删除的草稿选择。 */
  refreshPersonas = async () => {
    const epoch = ++this.personaEpoch
    try {
      const personas = await this.client.characters.listPersonas()
      if (this.closed || epoch !== this.personaEpoch) return
      const available = new Set(personas.map((item) => item.id))
      for (const input of this.inputs.values()) {
        if (input.userPersonaId && !available.has(input.userPersonaId)) input.userPersonaId = null
      }
      this.update({ personas, personaProblem: null })
    } catch (error) {
      if (epoch === this.personaEpoch) this.update({ personaProblem: error.message })
    }
  }

  /** @param {string|null} id 当前草稿使用的身份，空值表示无身份。 */
  choosePersona = (id) => {
    if (this.state.target.chatId || this.input().pending) return
    this.input().userPersonaId = id
    this.update({})
  }
  async loadReasoningModels(epoch) {
    if (!this.client.settings.listReasoningModels) return
    for (const refresh of [false, true]) {
      try {
        const reasoningModels = await this.client.settings.listReasoningModels(refresh)
        if (epoch !== this.connectionEpoch || this.closed) return
        this.update({ reasoningModels })
      } catch {
        return
      }
    }
  }
  // 仅保存本标签页的输入框文本。刷新后附件租约、待执行的意图和命令身份都不能复用。
  saveText(key, text) {
    if (this.closed) return
    try {
      if (text) this.draftStorage?.setItem(DRAFT_PREFIX + key, text)
      else this.draftStorage?.removeItem(DRAFT_PREFIX + key)
    } catch {
      // 存储已满时也不要在下一次刷新后展示旧内容。
      try {
        this.draftStorage?.removeItem(DRAFT_PREFIX + key)
      } catch {
        /* 隐私模式下仅保留内存输入。 */
      }
    }
  }
  input(target = this.state.target) {
    const key = inputKey(target)
    if (!this.inputs.has(key)) {
      const model = target.chatId ? null : this.recentModel()
      const input = {
        text: '',
        pending: false,
        intent: null,
        model,
        attachments: new AttachmentDraft(this.client)
      }
      try {
        input.text = this.draftStorage?.getItem(DRAFT_PREFIX + key) ?? ''
      } catch {
        /* 禁用存储不影响编辑。 */
      }
      const storage = optionalPlatform()?.drafts
      const fileKey = () => DRAFT_PREFIX + (input.chatId ? 'chat:' + input.chatId : key) + '.files'
      if (storage) {
        try {
          const files = JSON.parse(storage.getItem(fileKey()) ?? '[]')
          if (Array.isArray(files))
            for (const name of files)
              input.attachments.items.push({ id: this.randomId(), name, state: 'missing' })
        } catch {
          /* 不可用的本机记录不影响编辑。 */
        }
      }
      input.attachments.subscribe(() => {
        if (storage && !this.closed) {
          try {
            const names = input.attachments.items.map((file) => file.name)
            if (!input.pending) optionalPlatform()?.offline?.history.edited(key, null)
            if (names.length) storage.setItem(fileKey(), JSON.stringify(names))
            else storage.removeItem(fileKey())
          } catch {
            /* 禁用存储时保留内存中的附件。 */
          }
        }
        if (this.inputs.get(inputKey(this.state.target)) === input) this.update({})
      })
      this.inputs.set(key, input)
    }
    return this.inputs.get(key)
  }
  select(target, { restoreStage = false } = {}) {
    this.stopChat?.()
    const previous = this.tabTargets.get(this.state.target.tab)
    if (previous && previous.tab !== target.tab) this.rememberOther(previous)
    this.tabTargets.set(target.tab, target)
    const epoch = ++this.epoch
    const input = this.input(target)
    this.update({
      target,
      snapshot: null,
      restoredStage: null,
      draft: input.text,
      draftBackground: target.chatId ? null : (input.background ?? null),
      draftOutfit: target.chatId ? null : (input.outfit ?? null),
      draftModel: input.model ?? null,
      sending: input.pending,
      problem: null
    })
    try {
      this.storage?.setItem(NAVIGATION_KEY, JSON.stringify(target))
    } catch {
      /* 导航保存失败不阻止聊天。 */
    }
    if (!target.chatId) return
    if (restoreStage) void this.restoreStage(target.chatId, epoch)
    this.stopChat = this.client.conversations.observe(
      target.chatId,
      (snapshot) => {
        if (epoch !== this.epoch) return
        if (snapshot.local) {
          if (!this.state.snapshot && snapshot.chat.id === target.chatId)
            this.update({ snapshot, restoredStage: null })
          return
        }
        this.acceptSnapshot(snapshot, true)
      },
      {
        historyDeltas: true,
        onProblem: (problem) => {
          if (epoch !== this.epoch || this.closed) return
          this.update({ problem: problem.message })
          // 对话可能已在另一端删除，仅由成功获取的目录决定是否切换聊天。
          if (problem.code === 'chat_unavailable') void this.refreshChats().catch(() => {})
        }
      }
    )
  }
  selectChat = (chat) =>
    this.select({ characterId: chat.characterIds[0] ?? null, chatId: chat.id, tab: chat.mode })
  newChat = (characterId = this.state.target.characterId) => {
    const target = { characterId, chatId: null, tab: 'single-character' }
    const input = this.input(target)
    if (!input.pending) {
      input.outfit = null
      input.outfits = {}
      this.clearBackground(input)
    }
    this.select(target)
  }
  /** @param {HomeTarget} target 另一个页签最后停留的会话或新对话。 */
  rememberOther(target) {
    this.tabTargets.set(target.tab, target)
    try {
      this.storage?.setItem('otherNavigation', JSON.stringify(target))
    } catch {
      /* 本次运行仍然保留选择。 */
    }
  }
  setTab = (tab) => {
    if (tab === this.state.target.tab) return
    const remembered = this.tabTargets.get(tab)
    const chat = this.state.chats.find(
      (item) => item.id === remembered?.chatId && item.mode === tab && !item.offlineMissing
    )
    let characterId = remembered?.characterId ?? this.state.target.characterId
    if (chat) characterId = chat.characterIds[0] ?? characterId
    else if (!this.state.characters.some((item) => item.id === characterId))
      characterId = this.state.characters[0]?.id ?? null
    this.select({ tab, characterId, chatId: chat?.id ?? null })
  }
  async createTheatre(characterIds, settings, title) {
    const draft = this.input({ tab: 'scripted-dialogue', chatId: null })
    if (draft.background)
      settings = {
        ...settings,
        presentation: { ...settings.presentation, background: draft.background }
      }

    const id = await this.client.conversations.createChat({
      mode: 'scripted-dialogue',
      characterIds,
      settings,
      title
    })
    this.clearBackground(draft)
    await this.refresh()
    this.select({ chatId: id, characterId: characterIds[0], tab: 'scripted-dialogue' })
  }

  /** 汇总当前正在等待发送受理的对话与新建草稿角色，供侧栏在受理返回前立即反馈。 */
  pendingState() {
    const pendingChatIds = []
    const pendingCharacterIds = []
    for (const [key, input] of this.inputs) {
      if (!input.pending) continue
      if (key.startsWith('chat:')) pendingChatIds.push(key.slice(5))
      else if (key.startsWith('new:')) pendingCharacterIds.push(key.slice(4))
    }
    return { pendingChatIds, pendingCharacterIds }
  }
  async generateTheatre(expectedScript) {
    const { target, snapshot } = this.state
    const input = this.input()
    if (
      !snapshot?.admission.canGenerate ||
      input.savingModel ||
      input.pending ||
      this.reasoningState().conflict
    )
      return
    input.pending = true
    this.liveTheatre = target
    this.update({ sending: true, problem: null, ...this.pendingState() })
    const options = { requestId: this.randomId() }
    try {
      if (input.savingPreferences) await input.savingPreferences
      const turn = snapshot.chat.turns.at(-1)
      await this.client.conversations.generateScenario(
        target.chatId,
        options,
        turn?.id ?? null,
        expectedScript ?? snapshot.history?.turns
      )
    } catch (error) {
      this.acceptConflict(error)
      if (this.state.target === target) this.update({ problem: error.message })
    } finally {
      input.pending = false
      const pending = this.pendingState()
      if (this.input() === input) this.update({ sending: false, ...pending })
      else this.update(pending)
    }
  }

  enabledTools() {
    return (
      this.input().tools ??
      this.state.snapshot?.chat.meta.settings.tools?.enabled ??
      defaultToolNames(this.state.target.tab)
    )
  }
  /** @param {boolean} autoEnabled 当前人格是否默认启用语音。 @returns {boolean} 当前对话的合成偏好。 */
  replyVoiceEnabled(autoEnabled) {
    return (
      this.input().speechEnabled ??
      this.state.snapshot?.chat.meta.settings.speech?.enabled ??
      Boolean(this.state.settings?.speech?.enabled || autoEnabled)
    )
  }

  /** @param {boolean} enabled 下一轮是否自动合成。 @returns {Promise<void>} 已保存到当前对话或首轮草稿。 */
  setReplyVoice = async (enabled) => {
    const { chatId } = this.state.target
    const input = this.input()
    if (input.pending || input.savingReplyVoice) return
    if (!chatId) {
      input.speechEnabled = enabled
      this.update({ problem: null })
      return
    }
    input.savingReplyVoice = true
    this.update({ problem: null })
    try {
      await this.client.conversations.patchSettings(chatId, { speech: { enabled } })
      await this.refreshSnapshot(chatId)
    } finally {
      delete input.savingReplyVoice
      if (this.input() === input) this.update({})
    }
  }

  acceptConflict = (error) => {
    if (error.code === 'history_changed') this.acceptSnapshot(error.problem?.snapshot)
  }

  /** HTTP 可以先于推送返回。相同运行实例只前进，重连建立新基线。 */
  acceptSnapshot(snapshot, fromSubscription = false) {
    if (!snapshot || snapshot.local || snapshot.chat.id !== this.state.target.chatId) return
    const current = this.state.snapshot
    if (
      current &&
      !current.local &&
      (snapshot.runtimeId === current.runtimeId
        ? snapshot.revision < current.revision
        : !fromSubscription)
    )
      return
    if (
      current?.activeTurnId &&
      current.runtimeId === snapshot.runtimeId &&
      snapshot.activeTurnId !== current.activeTurnId &&
      snapshot.executions?.some(
        (run) => run.turnId === current.activeTurnId && run.state === 'finished'
      )
    )
      optionalPlatform()?.alerts?.completed()
    this.recoverMissingEdits(snapshot.chat.id, snapshot.chat.turns)
    this.update({ snapshot, restoredStage: null, recoveredDrafts: this.recoveryList() })
  }

  /** 只接收当前会话的版本，避免一次查询覆盖更新的观察快照。 */
  async refreshSnapshot(chatId) {
    if (this.state.target.chatId !== chatId) return
    const snapshot = await this.client.conversations.getSnapshot(chatId)
    this.acceptSnapshot(snapshot)
  }

  /** 连续点击按顺序保存，读取已提交版本后才撤下对应的乐观显示。 */
  async saveToolPreference(input, id, save, finish) {
    const task = (input.savingPreferences ?? Promise.resolve()).catch(() => {}).then(save)
    input.savingPreferences = task
    try {
      await task
      await this.refreshSnapshot(id)
      return true
    } catch (error) {
      if (this.state.target.chatId === id) this.update({ problem: error.message })
      return false
    } finally {
      if (input.savingPreferences === task) delete input.savingPreferences
      finish()
      this.update({})
    }
  }
  async setTools(enabled, intent) {
    const input = this.input()
    const id = this.state.target.chatId
    input.toolConflict = null
    input.tools = enabled
    this.update({})
    if (id)
      await this.saveToolPreference(
        input,
        id,
        async () => {
          try {
            await this.client.conversations.changeTools(id, intent)
          } catch (error) {
            if (error.code !== 'tool_conflict') throw error
            if (input.tools === enabled)
              input.toolConflict = {
                ...intent,
                expected: error.problem.expected,
                message: error.message
              }
          }
        },
        () => {
          if (input.tools === enabled) delete input.tools
        }
      )
  }
  resolveToolConflict(accept) {
    const input = this.input()
    if (!accept) {
      input.toolConflict = null
      this.update({})
      return
    }
    const { names, expected, enabled } = input.toolConflict
    void this.setTools(applyToolSelection(this.enabledTools(), names, enabled), {
      names,
      expected,
      enabled
    })
  }
  reasoningState() {
    const state = this.state
    const selected = state.snapshot?.diagnosticConnection ?? selectedModel(state)
    const model = (state.reasoningModels ?? []).find((m) =>
      selected
        ? m.connectionId === selected.connectionId && m.modelId === selected.modelId
        : state.builtinConnection && m.connectionId === 'builtin-up'
    )
    const key = JSON.stringify([model?.connectionId, model?.modelId])
    const settings = state.snapshot?.chat.meta.settings
    const value = this.input().reasoningProfiles?.[key] ??
      settings?.reasoningProfiles?.[key] ??
      settings?.generation?.reasoning ??
      state.settings?.generation?.reasoning ?? { enabled: true, effort: null }
    return { model, key, value, conflict: webConflict(model, this.enabledTools(), value) }
  }
  async setReasoning(value) {
    const { key } = this.reasoningState()
    const input = this.input()
    const id = this.state.target.chatId
    input.reasoningProfiles = { ...input.reasoningProfiles, [key]: value }
    this.update({})
    if (!id) return true
    return this.saveToolPreference(
      input,
      id,
      () => this.client.conversations.patchSettings(id, { reasoningProfiles: { [key]: value } }),
      () => {
        if (input.reasoningProfiles?.[key] === value) delete input.reasoningProfiles[key]
      }
    )
  }
  /** @returns {boolean} 附件租约、重试身份和未提交的编辑依赖当前页面，不能只恢复正文。 */
  canReleaseWindow() {
    if (this.closed || this.state.loading || this.activeEdits.size || this.recoveries.size)
      return false
    for (const [key, input] of this.inputs) {
      if (
        input.pending ||
        input.intent ||
        input.background ||
        input.outfit ||
        input.attachments.items.length ||
        input.savingModel ||
        input.savingReplyVoice
      )
        return false
      if (input.text && this.draftStorage?.getItem(DRAFT_PREFIX + key) !== input.text) return false
    }
    return true
  }

  setDraft = (text) => {
    optionalPlatform()?.offline?.history.edited(inputKey(this.state.target), text)
    this.input().text = text
    this.saveText(inputKey(this.state.target), text)
    this.update({ draft: text })
  }
  /** @param {InputSession} input 命令选中时的原始草稿。 @param {string} text 选中时的查询。 @returns {void} 仅清除原查询，保留该会话的附件和执行期间的新输入。 */
  consumeCommandText(input, text) {
    if (input.text !== text) return
    input.text = ''
    for (const [key, current] of this.inputs) if (current === input) this.saveText(key, '')
    if (input === this.input()) this.update({ draft: '' })
  }
  recentModel() {
    try {
      const value = JSON.parse(this.storage?.getItem(RECENT_MODEL_KEY) ?? 'null')
      if (modelExists(this.state.connections, value)) return value
    } catch {
      /* 损坏的本地模型记录不阻塞默认选择。 */
    }
    return (
      validUserSelection(this.state.connections, this.state.settings?.generation) ??
      firstAvailableModel(this.state.connections)
    )
  }

  /**
   * @param {ModelSelection} model 新选中的连接与模型。
   * @param {ModelSelection | null} [fakeConnection] 当前选择器提供的临时诊断连接。
   * @returns {Promise<void>} 自有模型成功选择后更新下次新对话的默认项。
   */
  chooseModel = async (model, fakeConnection = null) => {
    const { target, snapshot, connections } = this.state
    const isFake =
      fakeConnection?.connectionId === model.connectionId &&
      fakeConnection.modelId === model.modelId
    if (isFake) {
      if (!target.chatId || snapshot?.chat.meta.extensions?.diagnostic !== true) return
    } else if (!modelExists(connections, model)) {
      return
    }
    const input = this.input()
    if (input.savingModel || input.pending) return
    input.savingModel = true
    this.update({ problem: null })
    try {
      if (target.chatId) {
        await this.client.conversations.patchSettings(target.chatId, { generation: model })
        // 本机选择先于跨端订阅通知返回，发送前必须拿到切换后的设置。
        await this.refreshSnapshot(target.chatId)
      } else {
        const draft = this.input(target)
        draft.model = model
        if (this.state.target === target) this.update({ draftModel: model })
      }
      if (isFake) return true
      try {
        this.storage?.setItem(RECENT_MODEL_KEY, JSON.stringify(model))
      } catch {
        /* 临时选择仍然可用。 */
      }
      return true
    } catch (error) {
      if (this.state.target === target) this.update({ problem: error.message })
    } finally {
      delete input.savingModel
      if (this.input() === input) this.update({})
    }
  }

  /** 释放仅由当前输入草稿持有的背景，正式聊天在保存时接管引用。 */
  clearBackground(input) {
    if (input.backgroundDraft)
      void this.client.assets.discardDraft(input.backgroundDraft).catch(() => {})
    input.backgroundDraft = null
    input.background = null
    input.backgroundRevision = (input.backgroundRevision ?? 0) + 1
  }

  /** @param {import('../../../../shared/contracts/common.js').AssetRef|null} asset 背景原图，空值恢复内置背景。 */
  chooseBackground = async (asset) => {
    const target = this.state.target
    if (target.chatId) {
      await this.client.conversations.patchSettings(target.chatId, {
        presentation: { background: asset }
      })
      return
    }
    const input = this.input()
    if (input.pending) throw new Error('请等待对话创建完成。')
    const revision = (input.backgroundRevision = (input.backgroundRevision ?? 0) + 1)
    const draft =
      asset &&
      (await this.client.assets.createDraft([asset], () => {
        if (input.backgroundDraft !== draft.draftId) return
        this.clearBackground(input)
        if (!this.closed && this.input() === input)
          this.update({ draftBackground: null, problem: '背景已失效，请重新选择。' })
      }))
    if (
      this.closed ||
      input.pending ||
      input.backgroundRevision !== revision ||
      this.state.target !== target
    ) {
      if (draft) await this.client.assets.discardDraft(draft.draftId)
      return
    }
    this.clearBackground(input)
    input.backgroundDraft = draft?.draftId ?? null
    input.background = asset
    this.update({ draftBackground: asset })
  }

  /**
   * @param {string} formId 当前角色形态。
   * @param {import('../../../../shared/contracts/characters.js').CharacterModel} model 选中的服装。
   * @returns {Promise<void>} 正式对话只覆盖当前形态的服装，草稿保留到首轮提交。
   */
  chooseOutfit = async (formId, model, actorId, checkForm = false) => {
    const { chatId, tab } = this.state.target
    const characterId = tab === 'scripted-dialogue' ? actorId : this.state.target.characterId
    if (!characterId || (!chatId && tab !== 'single-character')) return
    if (chatId) {
      const patch = {
        characters: {
          [characterId]: {
            formId,
            modelOverrides: { [formId]: model.id }
          }
        }
      }
      if (checkForm)
        await this.client.conversations.patchSettings(chatId, patch, { expectedFormId: formId })
      else await this.client.conversations.patchSettings(chatId, patch)
    } else {
      const input = this.input()
      if (input.pending) return
      input.outfits ??= {}
      input.outfits[formId] = model
      input.outfit = { formId, model }
      this.update({ draftOutfit: input.outfit })
    }
  }

  /**
   * @param {string} characterId 删除服装的角色。
   * @param {string} formId 删除服装的形态。
   * @param {string} modelId 被删除的模型。
   */
  invalidateDraftOutfit(characterId, formId, modelId) {
    const draft = this.inputs.get(inputKey({ characterId, chatId: null }))
    if (draft?.outfits?.[formId]?.id === modelId) delete draft.outfits[formId]
    if (draft?.outfit?.formId !== formId || draft.outfit.model?.id !== modelId) return
    draft.outfit = { formId, model: null }
    if (!this.state.target.chatId && this.state.target.characterId === characterId)
      this.update({ draftOutfit: draft.outfit })
  }

  /** @param {string} formId 仅切换本次对话的人格，沿用该人格最近选择的服装。 */
  chooseForm = async (formId) => {
    const target = this.state.target
    if (this.state.sending) return
    if (target.chatId) {
      try {
        await this.client.conversations.patchSettings(target.chatId, {
          characters: { [target.characterId]: { formId } }
        })
      } catch (error) {
        if (this.state.target === target) this.update({ problem: error.message })
      }
      return
    }
    const input = this.input()
    input.outfit = { formId, model: input.outfits?.[formId] ?? null }
    this.update({ draftOutfit: input.outfit })
  }

  /** @param {InputSession} input 录音开始时绑定的草稿。 @param {string} text 识别结果。 */
  appendRecognition(input, text) {
    if (![...this.inputs.values()].includes(input)) return
    input.text += input.text && !/\s$/.test(input.text) ? '\n' + text : text
    for (const [key, current] of this.inputs) if (current === input) this.saveText(key, input.text)
    if (input === this.input()) this.update({ draft: input.text })
  }
  queueText() {
    const host = optionalPlatform()
    const { snapshot, target } = this.state
    const input = this.input()
    if (
      !host?.computer?.automatic ||
      host.computer.retained ||
      input.pending ||
      input.attachments.items.length ||
      target.tab !== 'single-character' ||
      snapshot?.chat.id !== target.chatId ||
      snapshot?.activeTurnId ||
      slashCommandQuery(input.text) !== null ||
      !snapshot?.history?.hash ||
      snapshot?.participantIssue
    )
      return false
    if (
      !host.offline.history.queueText(
        target.chatId,
        input.text,
        unescapeSlashMessage(input.text),
        snapshot.history.hash
      )
    )
      return false
    this.setDraft('')
    input.intent = null
    return true
  }

  /** @param {(chatId: string) => void} [onAccepted] 确认受理后通知舞台。 @param {boolean} [diagnosticCommands] 当前是否使用美元命令。 @returns {Promise<void>} 失败重试复用业务身份，迟到响应仅修改原会话。 */
  send = async (onAccepted, diagnosticCommands = false) => {
    if (
      optionalPlatform()?.offline &&
      (this.state.snapshot?.local || optionalPlatform().computer?.offline)
    )
      return
    const target = this.state.target
    const input = this.input(target)
    const draft = input.text
    // 草稿不限历史。点击发送后即使还需等待偏好设置，也不能悄悄换成新历史。
    const expectedHistory = this.state.snapshot?.history?.hash
    if (missingModel(this.state)) return
    if (
      input.pending ||
      input.savingModel ||
      input.savingReplyVoice ||
      slashCommandQuery(draft) !== null ||
      (diagnosticCommands && diagnosticCommandQuery(draft) !== null) ||
      (!draft.trim() && !input.attachments.items.length) ||
      input.attachments.items.some((item) => item.state !== 'ready') ||
      this.reasoningState().conflict ||
      target.tab !== 'single-character' ||
      !target.characterId
    )
      return
    const key = inputKey(target)
    const files = [...input.attachments.items]
    const settingsKey = JSON.stringify([
      files.map((f) => [f.id, f.attachment?.asset.id]),
      input.tools,
      input.reasoningProfiles,
      input.userPersonaId ?? null,
      input.background?.id ?? null,
      input.speechEnabled
    ])
    const text = diagnosticCommands
      ? unescapeDiagnosticMessage(unescapeSlashMessage(draft))
      : unescapeSlashMessage(draft)
    let chatId = input.chatId ?? target.chatId
    const draftModel = chatId ? null : validUserSelection(this.state.connections, input.model)
    const model = draftModel ?? selectedModel(this.state)
    const modelKey = JSON.stringify(model)
    const outfit = chatId ? null : input.outfit
    const overrides = Object.fromEntries(
      Object.entries(input.outfits ?? {}).map(([id, model]) => [id, model.id])
    )
    if (outfit?.model) overrides[outfit.formId] = outfit.model.id
    const outfitKey = outfit ? JSON.stringify([outfit.formId, overrides]) : null
    if (
      !input.intent ||
      input.intent.settingsKey !== settingsKey ||
      input.intent.text !== text ||
      input.intent.modelKey !== modelKey ||
      input.intent.outfitKey !== outfitKey
    )
      input.intent = {
        text,
        userPersonaId: input.userPersonaId,
        background: input.background,
        model,
        modelKey,
        outfit,
        overrides,
        outfitKey,
        settingsKey,
        requestId: this.randomId()
      }
    const intent = input.intent
    const ledger = optionalPlatform()?.offline?.history
    input.pending = true
    this.update({ sending: true, problem: null, ...this.pendingState() })
    try {
      if (input.savingPreferences) await input.savingPreferences
      if (files.some((file) => file.state !== 'ready')) throw Error('附件已失效，请先重试。')
      const submission = { text, attachments: files.map((file) => file.attachment) }
      const options = { requestId: intent.requestId }
      if (chatId) {
        const chatGeneration = this.state.snapshot?.chat?.meta?.settings?.generation
        // 仅当会话自身未指向有效自有模型时随轮次补齐兜底模型，避免覆盖对话已有设置。
        const turnOptions =
          intent.model && !modelExists(this.state.connections, chatGeneration)
            ? { ...options, generation: intent.model }
            : options
        if (ledger) await ledger.record(key, chatId, intent, draft, turnOptions, submission)
        await this.client.conversations.createTurn(chatId, submission, turnOptions, expectedHistory)
      } else {
        const settings = {}
        if (intent.background) settings.presentation = { background: intent.background }
        if (input.tools) settings.tools = { enabled: input.tools }
        if (input.reasoningProfiles) settings.reasoningProfiles = { ...input.reasoningProfiles }
        if (input.speechEnabled !== undefined) settings.speech = { enabled: input.speechEnabled }
        if (intent.model) settings.generation = intent.model
        if (intent.outfit) {
          const { formId } = intent.outfit
          settings.characters = {
            [target.characterId]: { formId, modelOverrides: intent.overrides }
          }
        }
        const chatOptions = {
          title: (text.trim() || files[0]?.name || '新对话').slice(0, 40),
          characterIds: [target.characterId],
          mode: 'single-character',
          ...(intent.userPersonaId ? { userPersonaId: intent.userPersonaId } : {}),
          ...(Object.keys(settings).length ? { settings } : {})
        }
        if (ledger)
          await ledger.record(key, chatId, intent, draft, options, submission, chatOptions)
        const result = await this.client.conversations.createChatWithTurn(
          chatOptions,
          submission,
          options
        )
        chatId = result.chatId
      }
      ledger?.finish(intent.requestId)
      for (const file of files) input.attachments.remove(file)
      if (!target.chatId) {
        this.clearBackground(input)
        delete input.userPersonaId
        delete input.tools
        delete input.reasoningProfiles
        delete input.speechEnabled
      }
      input.chatId = chatId
      input.model = null
      input.outfit = null
      if (input.text === draft) input.text = ''
      input.intent = null
      input.pending = false
      if (target.chatId && this.inputs.get(key) !== input) {
        // 删除通知可能先于已受理的发送响应到达，迟到响应不得复活旧输入框。
        if (!input.text && !input.attachments.items.length) this.recoveries.delete(chatId)
        this.update({ recoveredDrafts: this.recoveryList() })
        return
      }
      this.inputs.set('chat:' + chatId, input)
      // 新建占位草稿交给正式聊天后，下一次“新对话”必须得到新的会话身份。
      if (!target.chatId) {
        this.inputs.delete(key)
        this.saveText(key, '')
      }
      this.saveText('chat:' + chatId, input.text)
      onAccepted?.(chatId)
      // 已打开的对话会收到本轮更新，重新选择会丢掉订阅基线和已加载的舞台。
      if (!target.chatId && inputKey(this.state.target) === key) this.select({ ...target, chatId })
      else if (!target.chatId && this.tabTargets.get(target.tab) === target)
        this.rememberOther({ ...target, chatId })
      await this.refreshChats()
    } catch (error) {
      if (ledger) {
        ledger.settle(intent.requestId)
        void ledger.check()
      }
      if (error.code === 'history_changed') {
        input.intent = null
        this.acceptConflict(error)
      }
      if (inputKey(this.state.target) === key) this.update({ problem: error.message })
    } finally {
      ledger?.settle(intent.requestId)
      input.pending = false
      const pending = this.pendingState()
      if (this.input() === input) this.update({ sending: false, draft: input.text, ...pending })
      else this.update(pending)
    }
  }
  stop = async () => {
    const snapshot = this.state.snapshot
    if (!snapshot?.activeTurnId) return
    try {
      await this.client.conversations.stopTurn(snapshot.chat.id, snapshot.activeTurnId)
    } catch (error) {
      this.update({ problem: error.message })
    }
  }
  deleteChat = async (chat) => {
    try {
      const collection = await this.client.conversations.deleteChat(chat.id, chat.revision)
      await this.applyDeletedChats([chat.id])
      if (collection?.failed?.length || collection?.aborted)
        this.update({ problem: '聊天已删除，部分文件未能回收。可在存储空间再次清理。' })
      return true
    } catch (error) {
      if (['revision_conflict', 'chat_unavailable'].includes(error.code))
        await this.refreshChats().catch(() => {})
      this.update({ problem: error.message })
      return false
    }
  }
  /** @param {string[]} ids 确认已删除的聊天。清理页面的选择与主页应同步离开这些存档。 */
  async applyDeletedChats(ids) {
    this.forgetChats(ids)
    await this.refreshChats().catch((error) => this.update({ problem: error.message }))
  }

  /** 删除通知与本机响应可能先后到达。按旧侧栏顺序选相邻对话，不等待网络也不抢回导航。 */
  forgetChats(ids, available) {
    const deleted = new Set(ids)
    const { chats, target, characters } = this.state
    const next = available ?? chats.filter((c) => !deleted.has(c.id))
    ++this.chatListEpoch
    for (const id of deleted) {
      optionalPlatform()?.offline?.history.archive(
        'chat:' + id,
        chats.find((c) => c.id === id)?.title
      )
      this.recoverMissingEdits(id, [])
      const input = this.inputs.get('chat:' + id)
      this.inputs.delete('chat:' + id)
      this.saveText('chat:' + id, '')
      if (!input) continue
      if (input.text || input.attachments.items.length) {
        this.recoveries.set(id, {
          input,
          title: chats.find((c) => c.id === id)?.title || '已删除的对话'
        })
      }
    }
    for (const saved of this.tabTargets.values()) {
      if (saved.tab !== target.tab && deleted.has(saved.chatId))
        this.rememberOther({ ...saved, chatId: null })
    }
    if (deleted.has(target.chatId)) {
      const index = chats.findIndex((c) => c.id === target.chatId)
      const old = chats[index]
      const eligible = next.filter(
        (c) =>
          !c.participantIssue &&
          !c.offlineMissing &&
          c.mode === target.tab &&
          (target.tab === 'single-character'
            ? c.characterIds[0] === target.characterId
            : old &&
              old.characterIds.length === c.characterIds.length &&
              old.characterIds.every((id) => c.characterIds.includes(id)))
      )
      const ordered = [...chats.slice(index + 1), ...chats.slice(0, Math.max(0, index)).reverse()]
      const neighbor =
        ordered.map((c) => eligible.find((item) => item.id === c.id)).find(Boolean) ?? eligible[0]
      if (neighbor) this.selectChat(neighbor)
      else
        this.select({
          ...target,
          chatId: null,
          characterId:
            characters.length && !characters.some((c) => c.id === target.characterId)
              ? characters[0].id
              : target.characterId
        })
    }
    this.update({ chats: next, recoveredDrafts: this.recoveryList() })
  }
  /** 编辑器只在内容改过且仍打开时登记，正常关闭或开始提交即取消登记。 */
  trackEdit = (chatId, turnId, text) => {
    const key = JSON.stringify([chatId, turnId])
    this.activeEdits.set(key, { chatId, turnId, text })
    return () => {
      this.activeEdits.delete(key)
    }
  }

  recoverMissingEdits(chatId, turns) {
    for (const [key, edit] of this.activeEdits) {
      if (edit.chatId !== chatId || turns?.some((turn) => turn.id === edit.turnId)) continue
      this.activeEdits.delete(key)
      // 原附件随原消息归档，不能复制已失去资源引用的文件。
      this.recoveries.set('edit:' + key, {
        edit: true,
        title: this.state.snapshot?.chat.title || '原对话',
        input: { text: edit.text, attachments: new AttachmentDraft(this.client) }
      })
    }
  }

  recoveryList() {
    return [...this.recoveries].map(([id, { input, title, edit = false }]) => ({
      edit,
      id,
      title,
      text: input.text,
      files: input.attachments.items.map((f) => f.name)
    }))
  }
  /** 用户主动恢复时追加到当前输入框。转移附件租约，避免提前释放或重复上传。 */
  restoreDraft(id) {
    const record = this.recoveries.get(id)
    if (!record || this.state.target.tab !== 'single-character') return
    const from = record.input
    const to = this.input()
    if (from.pending || to.pending || from.attachments.items.some((f) => f.state === 'importing')) {
      this.update({ problem: '请等待发送或附件导入完成后再恢复。' })
      return
    }
    to.text = [to.text, from.text].filter(Boolean).join('\n')
    this.saveText(inputKey(this.state.target), to.text)
    to.intent = null
    from.attachments.transferTo(to.attachments)
    this.recoveries.delete(id)
    this.update({ draft: to.text, problem: null, recoveredDrafts: this.recoveryList() })
  }
  discardRecovery(id) {
    this.recoveries.get(id)?.input.attachments.clear()
    this.recoveries.delete(id)
    this.update({ recoveredDrafts: this.recoveryList() })
  }
  retrySave = async () => {
    const chatId = this.state.target.chatId
    if (!chatId) return
    try {
      await this.client.conversations.retrySave(chatId)
      this.update({ problem: null })
    } catch (error) {
      this.update({ problem: error.message })
    }
  }
  dismiss = async (id) => {
    try {
      await this.client.notices.dismiss(id)
    } catch (error) {
      this.update({ problem: error.message })
    }
  }
  dispose() {
    this.closed = true
    this.mountEpoch += 1
    this.refreshEpoch += 1
    this.connectionEpoch += 1
    this.chatListEpoch += 1
    this.epoch += 1
    this.stopChat?.()
    this.stopChat = null
    this.stops?.forEach((stop) => stop())
    this.stops = null
    for (const input of this.inputs.values()) {
      input.attachments.clear()
      this.clearBackground(input)
    }
    for (const { input } of this.recoveries.values()) input.attachments.clear()
    this.activeEdits.clear()
    this.recoveries.clear()
    this.listeners.clear()
  }
}

/** @param {HomeState} state 主页快照。 @returns {boolean} 已明确选择的自有模型失效，不得改用另一个自有连接。 */
export function missingModel(state) {
  if (state.snapshot?.diagnosticConnection || state.builtinConnection) return false
  const pair = state.target.chatId
    ? state.snapshot?.chat.meta.settings.generation
    : state.draftModel
  return Boolean(
    pair?.connectionId &&
    pair.modelId &&
    pair.connectionId !== 'builtin-up' &&
    !modelExists(state.connections, pair)
  )
}

/** @param {object} state 主页快照。 @returns {boolean} 当前选择是否指向确实存在的连接和模型；不推断凭据或网络可用性。 */
export function hasConnection(state) {
  const builtin =
    state.builtinConnection && state.snapshot?.chat.meta.extensions?.diagnostic !== true
  return Boolean(builtin || modelExists(state.connections, selectedModel(state)))
}

function modelExists(connections, pair) {
  return Boolean(
    pair &&
    connections.some(
      (item) =>
        item.id === pair.connectionId && item.models.some((model) => model.id === pair.modelId)
    )
  )
}

/**
 * 从连接目录中选取第一个包含模型的条目作为兜底默认模型。
 * @param {import('../../../../shared/contracts/models.js').ConnectionDefinition[]} connections 可用连接列表。
 * @returns {ModelSelection|null} 第一个可用连接的首个模型；无可用模型时返回 null。
 */
function firstAvailableModel(connections) {
  for (const item of connections) {
    if (item.models?.length) return { connectionId: item.id, modelId: item.models[0].id }
  }
  return null
}

/**
 * 校验模型选择是否指向当前存在的自有连接（排除内置连接）。
 * @param {import('../../../../shared/contracts/models.js').ConnectionDefinition[]} connections 可用连接列表。
 * @param {Partial<ModelSelection>|null|undefined} selection 待校验的模型配置。
 * @returns {ModelSelection|null} 合法的自有模型选择，无效时返回 null。
 */
function validUserSelection(connections, selection) {
  if (
    selection?.connectionId &&
    selection.modelId &&
    selection.connectionId !== 'builtin-up' &&
    modelExists(connections, selection)
  )
    return { connectionId: selection.connectionId, modelId: selection.modelId }
  return null
}

/** @param {HomeState} state 当前对话或待发送的草稿。 @returns {ModelSelection|null} 生效的自有模型。 */
export function selectedModel(state) {
  if (missingModel(state)) return null
  if (!state.target.chatId) {
    return (
      validUserSelection(state.connections, state.draftModel) ??
      validUserSelection(state.connections, state.settings?.generation) ??
      firstAvailableModel(state.connections)
    )
  }
  const chat = state.snapshot?.chat
  if (!chat) return null
  const generation = chat.meta.settings.generation
  if (chat.meta.extensions?.pythonImport || chat.meta.extensions?.diagnostic)
    return validUserSelection(state.connections, generation)
  const selection = generation.connectionId ? generation : state.settings?.generation
  return validUserSelection(state.connections, selection) ?? firstAvailableModel(state.connections)
}
