import { API_METHODS } from '../../../shared/contracts/api.js'
/** @typedef {import('./phone-history.js').ChatCopy} ChatCopy */
/** @typedef {{offline:boolean, automatic:boolean, retained:boolean, reconnect:Function}} PhoneConnection 本机可读与远端已认证分开判断。 */

function characters(index) {
  return index.roles.map((role) => ({
    id: role.id,
    name: role.name,
    displayName: role.name,
    avatar: role.avatars[0] ?? null,
    defaultFormId: role.defaultFormId ?? role.outfits.find((o) => o.id === role.defaultId)?.formId,
    forms: [
      ...new Map(
        role.outfits.map((o) => [o.formId, { id: o.formId, displayName: o.formName }])
      ).values()
    ]
  }))
}

function model(index, id) {
  return index.models.find((m) => m.presentation.model.id === id)
}

function fallback(index, id) {
  const key = index.scenes.flatMap((s) => s.actors).find((a) => a.id === id)?.key
  return index.models.find((m) => m.key === key) ?? index.models.find((m) => m.roleId === id)
}

function localScene(index, chat, source = chat.stage) {
  const slots = chat.characterIds.map((id) => {
    const slot = source?.slots.find((s) => s.id === id)
    const official = index.directory?.scenes?.find((s) => s.chatId === chat.id)
    const actor = official?.actors.find((a) => a.id === id)
    const role = index.roles.find((r) => r.id === id)
    const historic = slot?.presentation?.model?.id
    const current = role?.outfits.find(
      (o) =>
        o.formId === (actor?.formId ?? role.defaultFormId) &&
        (actor?.modelId ? o.id === actor.modelId : o.primary)
    )
    const replay = source !== chat.stage && chat.mode === 'scripted-dialogue'
    const retain = replay && role?.outfits.some((o) => o.presentation.model.id === historic)
    const wanted = actor && !retain ? current?.presentation?.model?.id : historic
    const saved = wanted && model(index, wanted)
    return {
      id,
      displayName: index.roles.find((r) => r.id === id)?.name ?? id,
      ...slot,
      presentation: saved
        ? ((actor && !retain ? current.presentation : slot?.presentation) ?? saved.presentation)
        : null,
      missingModel: !!wanted && !saved
    }
  })
  const directory = index.directory?.scenes?.find((s) => s.chatId === chat.id)
  const ref = source === chat.stage && directory ? { id: directory.background } : source?.background
  const background = index.images.some((i) => i.id === ref?.id) ? ref : null
  return { slots, background }
}

function withAudio(index, guide) {
  if (!guide.audio || index.images.some((i) => i.id === guide.audio.asset.id)) return guide
  return { ...guide, audio: null }
}

/** @param {object} index 校验通过的媒体。 @param {ChatCopy} chat 只读会话。
 * @param {object} target 整场、单轮或单句。 @returns {object} 可供同一个播放器使用的材料。 */
export function localReplay(index, chat, target) {
  const guides = [],
    scenes = []
  for (const replay of chat.replays ?? []) {
    if (target.kind !== 'script' && replay.turnId !== (target.line?.turnId ?? target.turnId))
      continue
    const lines = replay.guides.filter(
      (g) => !target.line || g.lineRef.lineId === target.line.lineId
    )
    if (!lines.length) continue
    scenes.push({
      start: guides.length,
      scene: localScene(index, chat, replay.scene),
      defaultPerformances: replay.defaultPerformances
    })
    guides.push(...lines.map((g) => withAudio(index, g)))
  }
  if (!guides.length) throw Error('本机暂无这段演出，请联网同步。')
  return { ...scenes[0], guides, scenes }
}

/** @param {object} index 已下载的资源。 @param {ChatCopy} copy 本机副本。
 * @returns {object} 仅供主页显示，绝不传入在线订阅的增量合并器。 */
export function homeCopy(index, copy) {
  const turns = new Map()
  const names = Object.fromEntries(index.roles.map((r) => [r.id, r.name]))
  const audio = new Map()
  for (const replay of copy.replays ?? [])
    for (const g of replay.guides) audio.set(g.lineRef.lineId, withAudio(index, g).audio)
  for (const row of copy.rows ?? []) {
    if (!turns.has(row.turnId))
      turns.set(row.turnId, { id: row.turnId, input: { messageId: null }, meta: {}, messages: [] })
    const { messages } = turns.get(row.turnId)
    if (row.kind === 'user' || (!row.kind && !row.speakerId && row.name === '你')) {
      turns.get(row.turnId).input.messageId = row.id
      const attachments =
        row.files?.map((f) => ({ asset: { id: f.id }, name: f.name, mediaType: f.type })) ?? []
      messages.push({
        id: row.id,
        kind: 'user',
        source: { kind: 'manual' },
        content: { text: row.text, attachments }
      })
      continue
    }
    const speakerId =
      row.speakerId ??
      copy.characterIds.find((id) => names[id] === row.name) ??
      copy.characterIds[0]
    const messageId = row.messageId ?? row.id
    if (messages.at(-1)?.id !== messageId)
      messages.push({ id: messageId, kind: 'assistant', parts: [] })
    const parts = messages.at(-1).parts
    const partId = row.partId ?? row.id
    if (parts.at(-1)?.id !== partId) parts.push({ id: partId, kind: 'dialogue', lines: [] })
    const missing = row.audio && !index.images.some((i) => i.id === row.audio)
    parts.at(-1).lines.push({
      id: row.id,
      speakerId,
      speakerName: row.name,
      text: row.text,
      translation: row.translation,
      audio: audio.get(row.id) ?? (!missing && row.audio ? { asset: { id: row.audio } } : null),
      missingAudio: !!missing
    })
  }
  const scene = localScene(index, copy)
  const settings = {
    generation: {},
    characters: copy.selections ?? {},
    presentation: {
      background: scene.background,
      characters: {},
      frames: copy.frames,
      orientation: copy.orientation
    }
  }
  const chat = {
    id: copy.id,
    mode: copy.mode,
    characterIds: copy.characterIds,
    revision: copy.revision,
    title: copy.title,
    meta: { settings, reminders: [], lotteries: [], extensions: { characterNames: names } },
    turns: [...turns.values()]
  }
  return {
    chat,
    local: true,
    truncated: !!copy.truncated,
    runtimeId: 'local',
    revision: copy.revision,
    activity: 'idle',
    executions: [],
    synthesizingLines: [],
    audioProblems: [],
    activeTurnId: null,
    persistence: { state: 'saved' },
    history: { hash: copy.active || !copy.rows ? undefined : copy.hash, turns: [] },
    admission: { canGenerate: false, canEditHistory: false, reasons: ['offline'] },
    presentation: { sequenceId: 'local:' + copy.id, lines: [] }
  }
}

/** @param {object} client 本次独立连接。 @param {object} store 当前电脑的缓存。
 * @param {PhoneConnection} connection 原生连接状态。 @returns {void} 本机只覆盖可安全读取的投影，保留原始观察通道。 */
export function installHomeCopy(client, store, connection) {
  const index = () => store.getSnapshot().index
  const chats = () => store.history.current().chats
  function copy(id) {
    const result = chats().find((c) => c.id === id)
    if (!result) throw Error('本机暂无这段记录。')
    return result
  }
  const reads = {
    onboarding: { getState: () => ({ initialized: true }) },
    setup: { listJobs: () => [], getFeatureState: () => ({}) },
    settings: {
      get: () => ({
        local: true,
        generation: {},
        display: {},
        ...store.history.current().preferences,
        speech: {},
        tools: {},
        bgm: { enabled: false }
      }),
      listConnections: () => [],
      connectionAvailability: () => ({ builtin: false }),
      listReasoningModels: () => []
    },
    characters: {
      list: () => characters(index()),
      listPersonas: () => [],
      getPresentation: (id) => ({ presentation: fallback(index(), id)?.presentation ?? null })
    },
    performance: { getLocalStageMotions: (p) => model(index(), p.model.id)?.motions },
    conversations: {
      listChats: () =>
        chats().map(({ id, characterIds, title, mode, revision, rows }) => {
          const last = rows?.findLast((row) => row.kind !== 'user')
          return {
            id,
            characterIds,
            title,
            mode,
            revision,
            lastReply: last?.text || title,
            offlineMissing: !Array.isArray(rows),
            lastReplyTranslation: last?.translation
          }
        }),
      listReminders: () => [],
      getSnapshot: (id) => homeCopy(index(), copy(id)),
      getStagePresentation: (id) => localScene(index(), copy(id)).slots[0]?.presentation,
      getStageBackground: (id) => localScene(index(), copy(id)).background,
      getStagePreview: () => null,
      getReplayMaterials: (id, target) => localReplay(index(), copy(id), target)
    }
  }
  for (const [group, methods] of Object.entries(reads))
    for (const [key, local] of Object.entries(methods)) {
      const remote = client[group][key]
      if (!remote) continue
      client[group][key] = async (...args) => {
        if (connection.offline) return local(...args)
        if (group === 'performance' && key === 'getLocalStageMotions') {
          const cached = model(index(), args[0]?.model?.id)
          if (cached?.motions && cached.presentation.mapping?.id === args[0]?.mapping?.id)
            return cached.motions
        }
        if (
          group === 'conversations' &&
          key === 'getStagePresentation' &&
          chats().some((c) => c.id === args[0])
        ) {
          const cached = local(...args)
          if (cached) return cached
        }
        try {
          return await remote(...args)
        } catch (error) {
          if (connection.offline || error.code === 'offline') return local(...args)
          throw error
        }
      }
    }
  // 本机预览可以先于正式订阅出现。此时即便通道已恢复，仍不可修改该会话。
  const previews = new Map()
  for (const [name, write] of Object.entries(API_METHODS.conversations)) {
    const command = client.conversations[name]
    if (!write || !command) continue
    client.conversations[name] = async (...args) => {
      if (previews.has(args[0])) throw Error('正在同步对话，请稍后再试。')
      return command(...args)
    }
  }
  const observe = client.conversations.observe
  client.conversations.observe = (id, listener, options) => {
    const token = {}
    let authoritative = false
    let stopped = false
    const stop = observe(
      id,
      (snapshot) => {
        if (stopped) return
        if (previews.get(id) === token) previews.delete(id)
        authoritative = true
        listener(snapshot)
      },
      options
    )
    const cached = chats().find((c) => c.id === id)
    if (!authoritative && cached && (connection.offline || cached.rows || cached.stage)) {
      previews.set(id, token)
      listener(homeCopy(index(), cached))
    }
    return () => {
      if (previews.get(id) === token) previews.delete(id)
      stopped = true
      stop?.()
    }
  }
  const follow = client.performance.observe
  client.performance.observe = (id, listener) => {
    if (!id.startsWith('local:')) return follow(id, listener)
    const chat = copy(id.slice(6))
    const scene = localScene(index(), chat)
    const defaultPerformances = scene.slots.map((slot) => {
      const motions = model(index(), slot.presentation?.model.id)?.motions
      return {
        slotId: slot.id,
        resolvedPerformance: { motion: motions?.idleMotion, expression: motions?.expression }
      }
    })
    listener({ scene, defaultPerformances, current: null, transition: null })
    return () => {}
  }
}
