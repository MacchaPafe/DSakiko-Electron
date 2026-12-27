import { randomUuid } from '../host/random.js'
import { orderedJson } from '../../../shared/submission-material.js'
import { native } from './bridge.js'

export const draftPrefix = 'dsakiko.home.draft.v1.'

/** @typedef {{id:string,title:string,revision:number,characterIds:string[],mode:string,rows?:object[],rowScope?:'full'|'recent',rowsVersion?:string,replayVersion?:string,hash?:string,replays?:object[],stage?:object,truncated?:boolean}} ChatCopy 仅用于阅读，不能作为在线增量基线。 */
/** @typedef {{key:string,requestId:string,chatId:string|null,material:string,draft:string,status:string}} PendingSubmission 在传输之前同步落盘。 */

/** @param {object} info 电脑身份。 @param {Storage} storage 已按身份隔离的草稿存储。 @param {Function} [bridge] SQLite 消息通道。 @returns {object} 本机投影和受理确认。 */
export function createPhoneHistory(info, storage, bridge = native) {
  const scope = { serverId: info.serverId, fingerprint: info.fingerprint }
  const listeners = new Set()
  let client,
    flow,
    sequence = 0,
    data = { version: 1, chats: [], time: 0 },
    error = '',
    notice = ''
  let legacy = false
  let receipts = true
  let canSubmit = false
  let online = false
  const permitted = new Set()
  let generation = 0
  let snapshot
  const read = (key) => {
    const rows = JSON.parse(storage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) throw Error('本机草稿格式不兼容，请保留数据并更新客户端。')
    return rows
  }
  const sending = new Set()
  const pending = () => read('submissions')
  const saved = () => read('unsent')
  function notify() {
    snapshot = { ...data, error, notice, pending: pending(), saved: saved() }
    for (const fn of listeners) fn()
  }
  function set(key, items) {
    storage.setItem(key, JSON.stringify(items))
    notify()
  }
  function archive(key, title) {
    const text = storage.getItem(draftPrefix + key)
    if (!text) return
    const drafts = saved()
    if (!drafts.some((d) => d.key === key && d.text === text))
      set('unsent', [...drafts, { key, title, text }])
    storage.removeItem(draftPrefix + key)
  }
  async function open() {
    const result = await bridge('historyRead', scope)
    if (result.version && result.version !== 1) throw Error('请更新客户端后读取本机记录。')
    if (result.version) data = result
    const savedRows = pending()
    if (savedRows.some((row) => row.status === 'queued'))
      set(
        'submissions',
        savedRows.map((row) => (row.status === 'queued' ? { ...row, status: 'paused' } : row))
      )
    notify()
  }
  function finish(requestId) {
    permitted.delete(requestId)
    const list = pending()
    if (list.some((row) => row.requestId === requestId))
      set(
        'submissions',
        list.filter((row) => row.requestId !== requestId)
      )
  }
  function begin(key, chatId, intent, draft, options) {
    const material = JSON.stringify([
      intent.text,
      intent.settingsKey,
      intent.modelKey,
      intent.outfitKey
    ])
    const list = pending()
    const previous = list.find((item) => item.key === key)
    if (previous && (previous.offline || previous.status !== 'absent'))
      throw Error('上一条消息尚未确认是否发出，请先在侧栏检查。')
    if (previous?.material === material) options.requestId = intent.requestId = previous.requestId
    set('submissions', [
      ...list.filter((item) => item.key !== key),
      { key, chatId, requestId: options.requestId, material, draft, status: 'unknown' }
    ])
    sending.add(options.requestId)
  }
  async function record(key, chatId, intent, draft, options, submission, chatOptions) {
    if (!receipts || legacy) {
      if (pending().some((row) => row.key === key))
        throw Error('上次发送尚未核对，请更新电脑端并重连后再发送。')
      return
    }
    begin(key, chatId, intent, draft, options)
    const value = chatOptions
      ? { chatOptions, submission, options }
      : {
          input: {
            id: null,
            kind: 'user',
            source: { kind: 'manual' },
            content: submission,
            extensions: {}
          },
          options,
          replaceId: null
        }
    try {
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(orderedJson(value))
      )
      const rows = pending()
      const row = rows.find((item) => item.requestId === options.requestId)
      row.proof = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
      set('submissions', rows)
    } catch (error) {
      finish(options.requestId)
      throw error
    }
  }
  // 用户点击发送后才建立记录。许可只驻留本次页面，绝不从持久化状态重建。
  function queueText(chatId, draft, text, expectedHistory) {
    if (!canSubmit || !chatId || !expectedHistory || !text.trim() || legacy) return false
    const key = 'chat:' + chatId
    const rows = pending()
    if (rows.some((row) => row.key === key)) throw Error('请先处理上一条消息。')
    const requestId = randomUuid()
    const row = {
      key,
      chatId,
      requestId,
      draft,
      submission: { text, attachments: [] },
      options: { requestId },
      expectedHistory,
      status: 'queued',
      offline: true,
      edited: true
    }
    set('submissions', [...rows, row])
    permitted.add(requestId)
    return true
  }
  function change(id, patch) {
    const rows = pending()
    const row = rows.find((item) => item.requestId === id)
    if (!row) return false
    Object.assign(row, patch)
    set('submissions', rows)
    return true
  }
  function cancel(id) {
    const row = pending().find((item) => item.requestId === id)
    if (!row?.offline || !['queued', 'paused', 'conflict', 'rejected'].includes(row.status)) return
    const drafts = saved()
    if (!drafts.some((item) => item.key === row.key && item.text === row.draft))
      set('unsent', [...drafts, { key: row.key, title: '已取消发送', text: row.draft }])
    finish(id)
  }
  function resend(id) {
    const rows = pending()
    const row = rows.find((item) => item.requestId === id)
    const view = flow?.getSnapshot().snapshot
    if (
      !online ||
      !canSubmit ||
      !row?.offline ||
      !view ||
      view.local ||
      view.chat.id !== row.chatId ||
      !view.history?.hash ||
      !view.admission?.canGenerate ||
      sending.has(id)
    )
      return
    if (['conflict', 'paused', 'rejected'].includes(row.status)) {
      row.requestId = randomUuid()
      row.options = { requestId: row.requestId }
      row.expectedHistory = view.history.hash
    } else if (row.status !== 'absent') return
    else row.retryOriginal = true
    row.status = 'queued'
    set('submissions', rows)
    permitted.add(row.requestId)
    return enqueue(flush)
  }
  async function flush() {
    const epoch = generation
    if (
      !online ||
      !canSubmit ||
      legacy ||
      !flow ||
      globalThis.document?.hidden ||
      globalThis.window?.dsVisible === false
    )
      return
    for (const row of pending()) {
      const id = row.requestId
      if (row.status !== 'queued' || !permitted.has(id) || sending.has(id)) continue
      const { submission, options, chatId, expectedHistory } = row
      const view = await client.conversations.getSnapshot(chatId).catch(() => null)
      if (!view || view.local || !view.history?.hash || view.chat?.id !== chatId) continue
      const current = flow?.getSnapshot()?.snapshot
      if (current?.local && current.chat.id === chatId) continue
      // 丢回执后用户显式重试仍沿用原请求号。先让电脑查受理记录，再检查原历史。
      if (!row.retryOriginal && expectedHistory !== view.history.hash) {
        if (permitted.delete(id)) change(id, { status: 'conflict' })
        continue
      }
      if (!view.admission?.canGenerate) continue
      const input = {
        id: null,
        kind: 'user',
        source: { kind: 'manual' },
        content: submission,
        extensions: {}
      }
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(orderedJson({ input, options, replaceId: null }))
      )
      const proof = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join(
        ''
      )
      if (
        epoch !== generation ||
        !online ||
        !flow ||
        !canSubmit ||
        legacy ||
        !permitted.has(id) ||
        globalThis.document?.hidden ||
        globalThis.window?.dsVisible === false
      )
        return
      if (!change(id, { status: 'unknown', proof })) continue
      permitted.delete(id)
      sending.add(id)
      try {
        await client.conversations.createTurn(chatId, submission, options, expectedHistory)
        finish(id)
      } catch (e) {
        if (e.code === 'history_changed') {
          change(id, { status: 'conflict' })
          if (e.problem?.snapshot) flow?.acceptSnapshot?.(e.problem.snapshot)
        }
      } finally {
        sending.delete(id)
      }
    }
  }
  async function check() {
    if (!client || legacy || !receipts) return
    for (const entry of pending()) {
      if (legacy || !receipts) return
      if (
        sending.has(entry.requestId) ||
        (entry.offline && !['absent', 'unknown'].includes(entry.status))
      )
        continue
      let reply
      try {
        reply = await client.conversations.getSubmissionReceipt(
          entry.chatId,
          entry.requestId,
          entry.proof
        )
      } catch {
        continue
      }
      const current = pending()
      const original = current.find((row) => row.requestId === entry.requestId)
      if (!receipts || legacy || !original || !flow || sending.has(entry.requestId)) continue
      if (reply.status === 'accepted' || reply.status === 'removed') {
        const input = flow.inputs.get(entry.key)
        if (!original.edited && (storage.getItem(draftPrefix + entry.key) ?? '') === entry.draft) {
          storage.removeItem(draftPrefix + entry.key)
          storage.removeItem(draftPrefix + entry.key + '.files')
          if (input?.text === entry.draft) {
            input.text = ''
            input.intent = null
            for (const file of [...input.attachments.items]) input.attachments.remove(file)
            if (flow.input() === input) flow.update({ draft: '' })
          }
        }
        notice =
          reply.status === 'accepted'
            ? '电脑已收到上次发送的消息。'
            : '原消息已被移除，不会重新发送。'
        finish(entry.requestId)
        if (!entry.chatId && reply.status === 'accepted' && !original.edited) {
          const target = flow.getSnapshot().target
          if (!target.chatId && 'new:' + target.characterId === entry.key)
            flow.select({ ...target, chatId: reply.chatId })
        }
      } else {
        original.status = reply.status === 'absent' ? 'absent' : 'unknown'
        set('submissions', current)
      }
    }
  }
  async function save(next) {
    await bridge('historyWrite', { ...scope, projection: next })
    data = next
    notify()
  }
  let writes = Promise.resolve()
  function enqueue(fn) {
    writes = writes.then(fn).catch((e) => {
      error = e.message
      notify()
    })
    return writes
  }
  // 每一页都必须来自同一份历史。中途变化时保留旧副本，下一次同步重新读取。
  async function download(id, full, epoch, checkpoint, old) {
    // 完整下载结束时 before 也为空，不能仅凭游标复用不同范围的记录。
    const rowScope = full ? 'full' : 'recent'
    const rowsVersion = old?.rows && old.rowScope === rowScope ? old.rowsVersion : undefined
    const fetchPage = (before) =>
      client.conversations.getOfflineHistory(id, {
        replay: true,
        ...(checkpoint && !before && { includeDownloadInfo: true }),
        before,
        ...(rowsVersion && { rowsVersion })
      })
    let result = await fetchPage()
    if (full && !result.replays) throw Error('请更新电脑端后保存完整演出。')
    const visited = new Set()
    if (checkpoint) await checkpoint(1)
    while (full && result.truncated) {
      if (!checkpoint && epoch !== sequence) return null
      if (!result.before || visited.has(result.before)) throw Error('请更新电脑端后下载完整会话。')
      visited.add(result.before)
      const page = await fetchPage(result.before)
      if (checkpoint) await checkpoint(visited.size + 1)
      if (
        page.hash !== result.hash ||
        page.revision !== result.revision ||
        page.replayVersion !== result.replayVersion ||
        page.rowsVersion !== result.rowsVersion
      )
        throw Error('会话有更新，请重新同步。')
      result = {
        ...result,
        before: page.before,
        truncated: page.truncated,
        rows: page.rows && result.rows ? [...page.rows, ...result.rows] : undefined,
        replays: [...page.replays, ...result.replays]
      }
    }
    if (!result.rows && rowsVersion && rowsVersion === result.rowsVersion) {
      const rows = new Map(old.rows.map((row) => [JSON.stringify([row.turnId, row.id]), row]))
      for (const replay of result.replays)
        for (const guide of replay.guides) {
          const row = rows.get(JSON.stringify([replay.turnId, guide.lineRef.lineId]))
          if (!row) return download(id, full, epoch, checkpoint)
          guide.text = row.text
          guide.translation = row.translation
        }
      result.rows = old.rows
    }
    return { ...result, rowScope }
  }
  async function sync(epoch) {
    if (legacy || !flow || epoch !== sequence) return
    await flush()
    await check()
    if (legacy || !flow || epoch !== sequence) return
    const { complete, chats: list } = await client.conversations.getOfflineIndex()
    if (epoch !== sequence) return
    if (!complete || !Array.isArray(list)) throw Error('会话目录不完整，已保留上次记录。')
    const target = flow.getSnapshot().target
    const previous = new Map(data.chats.map((c) => [c.id, c]))
    const chats = []
    const recent = [target.chatId, ...(data.recent ?? []), ...list.map((c) => c.id)].filter(Boolean)
    const ids = new Set(list.map((c) => c.id))
    if (ids.size !== list.length || [...ids].some((id) => typeof id !== 'string' || !id))
      throw Error('电脑返回了无效目录，已保留上次记录。')
    const anchors = []
    const keep = [...new Set(recent.filter((id) => ids.has(id)))].slice(0, 10)
    for (const id of Object.keys(data.pins ?? {}))
      if (ids.has(id) && !keep.includes(id)) keep.push(id)
    for (const item of list) {
      const { id, title, characterIds, mode, revision } = item
      const old = previous.get(id)
      let history
      if (keep.includes(id)) {
        if (
          old?.revision === revision &&
          old.replayVersion === item.replayVersion &&
          old.rows &&
          old.replays &&
          old.rowScope === (data.pins?.[id] ? 'full' : 'recent') &&
          !old.active &&
          id !== target.chatId &&
          !(data.pins?.[id] && old.truncated)
        )
          history = old
        else history = await download(id, data.pins?.[id], epoch, undefined, old)
        if (epoch !== sequence) return
        if (old?.hash && history.hash !== old.hash && old.rows?.length) {
          const pos = 'reading.' + id
          let anchor
          try {
            anchor = JSON.parse(storage.getItem(pos) ?? 'null')
          } catch {
            anchor = null
          }
          if (!history.truncated && anchor?.id && !history.rows.some((r) => r.id === anchor.id)) {
            const valid = new Set(history.rows.map((row) => row.id))
            const at = old.rows.findIndex((row) => row.id === anchor.id)
            const neighbor =
              old.rows
                .slice(0, at)
                .reverse()
                .find((r) => valid.has(r.id)) ?? history.rows[0]
            anchors.push([
              pos,
              neighbor ? { chatId: id, id: neighbor.id, offset: 0, top: 0 } : null
            ])
          }
          const last = old.rows.at(-1).id
          notice = history.rows.some((r) => r.id === last)
            ? '有新消息，请查看最新记录。'
            : '历史已变化，请检查未发送的草稿。'
        }
      }
      chats.push({
        ...history,
        replayVersion: history?.replayVersion ?? item.replayVersion,
        id,
        title,
        characterIds,
        mode,
        revision: history?.revision ?? revision
      })
    }
    if (epoch !== sequence) return
    for (const [pos, anchor] of anchors) {
      if (anchor) storage.setItem(pos, JSON.stringify(anchor))
      else storage.removeItem(pos)
    }
    for (const row of pending()) if (row.offline && !ids.has(row.chatId)) cancel(row.requestId)
    for (const old of data.chats)
      if (!ids.has(old.id)) {
        archive('chat:' + old.id, old.title)
        storage.removeItem('reading.' + old.id)
      }
    error = ''
    const pins = Object.fromEntries(Object.entries(data.pins ?? {}).filter(([id]) => ids.has(id)))
    // 仅记录设置页可以离线展示的字段，不能缓存模型配置或服务连接。
    const settings = flow.getSnapshot().settings
    const preferences =
      settings && !settings.local
        ? {
            generation: {
              language: settings.generation?.language,
              translationLanguage: settings.generation?.translationLanguage
            },
            display: {
              preferChinesePreview: settings.display?.preferChinesePreview,
              showModelThinking: settings.display?.showModelThinking
            }
          }
        : data.preferences
    await save({ version: 1, chats, pins, preferences, recent: keep, time: Date.now() })
  }
  function observe(owner, backend, media) {
    flow = owner
    client = backend
    let timer,
      connected = false,
      prior,
      priorRoles,
      priorChats
    function refresh() {
      const state = owner.getSnapshot()
      if (legacy || !connected || state.loading || state.snapshot?.local) return
      const key = JSON.stringify([
        state.target.chatId,
        state.snapshot?.history?.hash,
        state.snapshot?.chat?.revision,
        state.snapshot?.activeTurnId,
        state.settings?.revision
      ])
      if (key === prior && priorChats === state.chats && priorRoles === state.characters) return
      priorRoles = state.characters
      prior = key
      priorChats = state.chats
      clearTimeout(timer)
      const epoch = ++sequence
      timer = setTimeout(
        () =>
          enqueue(async () => {
            await sync(epoch)
            if (epoch === sequence) void media()
          }),
        220
      )
    }
    const stop = owner.subscribe(refresh)
    function wake() {
      if (permitted.size) void enqueue(flush)
    }
    globalThis.window?.addEventListener?.('android-visibility', wake)
    globalThis.document?.addEventListener?.('visibilitychange', wake)
    const unwatch = backend.observeConnection((value) => {
      online = value.connected
      if (!value.connected) {
        generation++
        sequence++
        clearTimeout(timer)
      }
      if (value.connected && !connected) {
        prior = null
        if (permitted.size) void enqueue(flush)
      }
      connected = value.connected
      refresh()
    })
    return () => {
      sequence++
      stop()
      unwatch()
      clearTimeout(timer)
      globalThis.window?.removeEventListener?.('android-visibility', wake)
      globalThis.document?.removeEventListener?.('visibilitychange', wake)
      online = false
      generation++
      flow = null
    }
  }
  notify()
  return {
    open,
    queueText,
    resend,
    cancel,
    setCapabilities(caps) {
      receipts = caps.has('submission-receipt')
      canSubmit = caps.has('conditional-text') && receipts
      if (!canSubmit) generation++
    },
    suspend() {
      generation++
      for (const id of permitted) change(id, { status: 'paused' })
      permitted.clear()
    },
    setLegacy(value) {
      if (legacy === value) return
      legacy = value
      sequence++
      notify()
    },
    observe,
    begin,
    record,
    finish,
    settle: (id) => sending.delete(id),
    check: () => enqueue(check),
    archive,
    async preview(id, checkpoint) {
      if (!client || legacy) throw Error('请连接支持离线下载的电脑。')
      const chat = data.chats.find((item) => item.id === id)
      if (!chat) throw Error('会话已移除。')
      return { ...chat, ...(await download(id, true, sequence, checkpoint)) }
    },
    // 资源和会话在同一事务提交。排在之前的自动同步可能已经更新或移除了目标。
    commitDownload(chat, mode, commit) {
      const task = writes.then(async () => {
        const current = data.chats.find((item) => item.id === chat.id)
        if (legacy || !client || !current) throw Error('连接或会话已变化，请重试。')
        const latest = await client.conversations.getOfflineHistory(chat.id)
        if (
          latest.hash !== chat.hash ||
          latest.revision !== chat.revision ||
          latest.replayVersion !== chat.replayVersion
        )
          throw Error('会话有更新，请重新核对。')
        const next = {
          ...data,
          chats: data.chats.map((item) => (item === current ? { ...current, ...chat } : item)),
          pins: { ...data.pins, [chat.id]: mode }
        }
        await commit(next)
        data = next
        notify()
      })
      writes = task.catch(() => {})
      return task
    },
    pin(id, mode) {
      const epoch = ++sequence
      return enqueue(async () => {
        const pins = { ...data.pins }
        if (mode) pins[id] = mode
        else delete pins[id]
        await save({ ...data, pins })
        if (mode) await sync(epoch)
      })
    },
    retry() {
      const epoch = ++sequence
      return enqueue(() => sync(epoch))
    },
    current: () => snapshot,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    edited(key, text) {
      const rows = pending()
      const row = rows.find((r) => r.key === key)
      if (row && !row.edited && text !== row.draft) {
        row.edited = true
        set('submissions', rows)
      }
    },
    dismiss() {
      notice = ''
      notify()
    },
    discard(i) {
      set(
        'unsent',
        saved().filter((_, n) => n !== i)
      )
    },
    append(i) {
      if (!flow) return
      const draft = saved()[i]
      flow.setDraft([flow.input().text, draft.text].filter(Boolean).join('\n'))
      set(
        'unsent',
        saved().filter((_, n) => n !== i)
      )
    },
    clear() {
      sequence++
      return enqueue(() => {
        const chats = data.chats.filter((chat) => data.pins?.[chat.id])
        return save({
          ...data,
          chats,
          recent: chats.map((chat) => chat.id),
          time: chats.length ? data.time : 0
        })
      })
    }
  }
}
