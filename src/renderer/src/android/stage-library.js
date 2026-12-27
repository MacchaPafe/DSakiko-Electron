import { randomUuid } from '../host/random.js'
import { historyAssets, createChatDownloads } from './chat-downloads.js'
import { installSources } from './resource-source.js'
import { traceConnection } from './connectivity.js'
import { native } from './bridge.js'

export const standardBudget = 1_000_000_000

/** @typedef {{id:string,name:string,outfits:object[],backgrounds:string[],avatars:object[]}} StageRole 可展示的目录，不包含提示词、语音配置或会话正文。 */
/** @typedef {{actors:{id:string,name:string,key:string|null}[],background:string|null,time:number}} LocalScene 已验证的正式场景。 */
/** @typedef {{roles:StageRole[],scenes:LocalScene[],models:object[],images:object[],pins:string[],limit:number}} StageIndex 提交时按内容摘要核对引用。 */

function emptyIndex() {
  return {
    version: 1,
    roles: [],
    scenes: [],
    models: [],
    images: [],
    pins: [],
    limit: standardBudget
  }
}

function outfitKey(role, outfit) {
  const p = outfit.presentation
  return JSON.stringify([role.id, outfit.formId, outfit.id, p.model.id, p.mapping?.id])
}

function files(item) {
  if (item.file) return [item.file]
  return [item.manifest.entry, ...Object.values(item.manifest.files)]
}

function inventory(items) {
  const keep = {}
  for (const item of items)
    for (const { digest, size } of files(item)) {
      if (!/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(size) || size <= 0)
        throw Error('文件清单无效。')
      if (keep[digest] && keep[digest] !== size) throw Error('同一文件的大小不一致。')
      keep[digest] = size
    }
  return keep
}

function bytes(items) {
  return Object.values(items).reduce((sum, size) => sum + size, 0)
}

function contents(index) {
  return [...index.models, ...index.images]
}
function isComplete(item, available) {
  return files(item).every((file) => available[file.digest] === file.size)
}

function pinned(index, item) {
  if (
    index.historyFiles?.includes(
      item.manifest ? 'model:' + item.presentation.model.id : 'file:' + item.id
    )
  )
    return true
  return index.pins.some((id) => {
    if (item.roleId) {
      const role = index.roles.find((r) => r.id === id)
      return item.roleId === id && (!role || role.outfits.some((o) => o.key === item.key))
    }
    const role = index.roles.find((role) => role.id === id)
    return role?.backgrounds.includes(item.id) || role?.avatars.some((a) => a.id === item.id)
  })
}

function needed(scene, item) {
  return item.roleId ? scene.actors.some((a) => a.key === item.key) : scene.background === item.id
}

/** @param {StageIndex} index 本机清单。 @param {LocalScene} scene 备选场景。 @returns {boolean} 无模型角色不视作文件损坏。 */
export function sceneReady(index, scene) {
  return (
    !!scene &&
    scene.actors.every((actor) => !actor.key || index.models.some((m) => m.key === actor.key)) &&
    (!scene.background || index.images.some((image) => image.id === scene.background))
  )
}

/** @param {StageIndex} index 只保留校验成功的项。 @param {boolean} [clear] 清理标准缓存。 @returns {StageIndex} 保护主动下载和当前场景，按完整资源包而非单个纹理淘汰。 */
export function compactIndex(index, clear = false) {
  const items = contents(index)
  const fixed = items.filter((item) => pinned(index, item))
  const keep = new Set(fixed)
  const hashes = inventory(fixed)
  let used = 0
  const scene = index.scenes[0]
  if (!clear) {
    for (const item of items.sort(
      (a, b) => (scene ? Number(needed(scene, b)) - Number(needed(scene, a)) : 0) || b.last - a.last
    )) {
      if (keep.has(item)) continue
      const add = files(item).filter((f) => !hashes[f.digest])
      const delta = bytes(Object.fromEntries(add.map((f) => [f.digest, f.size])))
      if (used + delta > index.limit && !(scene && needed(scene, item))) continue
      used += delta
      for (const file of add) hashes[file.digest] = file.size
      keep.add(item)
    }
  }
  const result = {
    ...index,
    models: index.models.filter((item) => keep.has(item)),
    images: index.images.filter((item) => keep.has(item))
  }
  result.scenes = index.scenes.filter((scene) => sceneReady(result, scene)).slice(0, 12)
  for (const role of index.roles) {
    if (
      !index.pins.includes(role.id) ||
      result.scenes.some((s) => s.actors.length === 1 && s.actors[0].id === role.id)
    )
      continue
    const ready = result.models.filter((m) => m.roleId === role.id)
    const model = ready.find((m) => m.id === role.defaultId) ?? ready[0]
    if (model)
      result.scenes.push({
        actors: [{ id: role.id, name: role.name, key: model.key }],
        background: null,
        time: model.last
      })
  }
  return result
}

/** @param {StageRole[]} roles 电脑目录。 @param {object} selected 当前会话的最小外观选择。 @returns {LocalScene} 仅记录正式选择，不采用衣柜悬停试穿。 */
export function resolveScene(roles, selected) {
  const actors = selected.actors.map(({ id, formId, modelId }) => {
    const role = roles.find((r) => r.id === id)
    const outfit = role?.outfits.find(
      (o) => o.formId === formId && (modelId ? o.id === modelId : o.primary)
    )
    if (!role || (modelId && !outfit)) throw Error('当前服装已变化，请重新同步。')
    return { id, name: role.name, key: outfit?.key ?? null }
  })
  return { actors, background: selected.background, time: Date.now() }
}

function roleItems(role) {
  return [
    ...role.outfits,
    ...role.backgrounds.map((id) => ({ id })),
    ...role.avatars.map(({ id }) => ({ id, avatar: true }))
  ]
}
function requestedItems(roles, scene) {
  const items = []
  for (const actor of scene.actors) {
    const role = roles.find((r) => r.id === actor.id)
    if (actor.key) items.push(role.outfits.find((o) => o.key === actor.key))
  }
  if (scene.background) items.push({ id: scene.background })
  return items
}

/** @param {object} info 本次配对身份。 @param {object} auxiliary 仅供派生肖像、图库缩略图使用。 @param {Function} [bridge] 原生存储接口。 @returns {object} 当前电脑独立的离线资源管理器。 */
export function createStageLibrary(info, auxiliary, bridge = native) {
  const scope = { serverId: info.serverId, fingerprint: info.fingerprint }
  const call = (op, args) => bridge(op, { ...scope, ...args })
  let base,
    available = {},
    free = 0,
    client,
    selected
  let state = { index: emptyIndex(), busy: false, problem: '', status: '', missing: 0, staged: 0 }
  let onDemand = false
  let capabilities = new Set()
  let closeSources
  const transfers = new Map()
  const appeared = new Set()
  const deferred = new Map()
  const prefetching = new Set()
  const pendingAudio = new Map()
  let voiceEpoch = 0
  let resuming = false
  const progress = new Map()
  let queue = Promise.resolve()
  let sequence = 0
  let connected = false
  const listeners = new Set()
  function update(patch) {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  async function open(preview = false) {
    const reply = await call('stageOpen', { preview })
    onDemand = !!reply.onDemand
    base = reply.base
    available = reply.files
    free = reply.free
    const saved = reply.state
    if (saved.version && saved.version !== 1) throw Error('请升级客户端后打开本机数据。')
    const source = saved.version ? saved : emptyIndex()
    if (reply.migrating) {
      available = inventory(contents(source))
      queue = queue.then(() => open()).catch((error) => update({ problem: error.message }))
    }
    const valid = (item) => isComplete(item, available)
    const index = {
      ...source,
      models: source.models.filter(valid),
      images: source.images.filter(valid)
    }
    index.scenes = index.scenes.filter((scene) => sceneReady(index, scene))
    const missing = contents(source).length - contents(index).length
    update({
      index,
      missing,
      staged: Math.max(0, bytes(available) - bytes(inventory(contents(index))))
    })
    return index
  }
  // 目录中的文件仅是候选。原生层在交付 URL 前校验选中清单，并保护 SDK 迟读的依赖。
  async function verify(wanted, hold) {
    if (!onDemand) return available
    const start = performance.now()
    const result = await call('stageVerify', { files: wanted, hold })
    if (hold)
      traceConnection(
        '文件核验',
        Object.keys(result).length === Object.keys(wanted).length ? '完整' : '缺失',
        performance.now() - start
      )
    for (const key of Object.keys(wanted)) {
      if (result[key] === wanted[key]) available[key] = result[key]
      else delete available[key]
    }
    return result
  }
  function find(asset) {
    return (
      state.index.models.find((m) => m.presentation.model.id === asset.id) ??
      pendingAudio.get(asset.id) ??
      state.index.images.find((i) => i.id === asset.id)
    )
  }
  async function local(asset, hold) {
    const record = find(asset)
    if (!record || !isComplete(record, await verify(inventory([record]), hold))) return null
    if (record.file) return { file: record.file, url: base + record.file.digest }
    return {
      url: base + record.manifest.entry.digest,
      manifest: record.manifest,
      bounds: record.presentation.bounds
    }
  }
  async function commit(index, prune = true, projection) {
    const keep = inventory(contents(index))
    await call('stageCommit', { state: index, keep, prune, projection })
    closeSources?.published(
      new Set(contents(index).map((item) => item.presentation?.model.id ?? item.id))
    )
    if (prune) available = keep
    update({ index, staged: Math.max(0, bytes(available) - bytes(keep)) })
  }
  function run(task, preserveProblem = false) {
    const result = queue.then(async () => {
      update({
        busy: true,
        problem: preserveProblem ? state.problem : '',
        status: '正在检查本机文件…'
      })
      try {
        return await task()
      } catch (error) {
        update({ problem: error.message || '保存失败，请检查存储空间。' })
        await open().catch(() => {})
      } finally {
        update({ busy: false, status: '' })
      }
    })
    queue = result.catch(() => {})
    return result
  }
  async function catalog() {
    const old = state.index.directory
    const reply = capabilities.has('stage-directory')
      ? await client.conversations.getOfflineCatalog({ directory: true, known: old?.revision })
      : await client.conversations.getOfflineCatalog()
    const { roles, version } = reply
    if (version === 2 && reply.unchanged && old?.revision && reply.revision === old.revision)
      return { roles: state.index.roles, directory: old }
    if (version === 2) {
      if (
        !reply.complete ||
        !reply.revision ||
        !Array.isArray(reply.scenes) ||
        !Array.isArray(roles) ||
        new Set(reply.scenes.map((item) => item.chatId)).size !== reply.scenes.length ||
        reply.scenes.some((item) => !item.chatId || !Array.isArray(item.actors)) ||
        new Set(roles.map((role) => role.id)).size !== roles.length
      )
        throw Error('资源目录不完整。')
    } else if (version !== 1) throw Error('电脑端暂不支持离线舞台，请更新电脑端。')
    for (const role of roles)
      for (const outfit of role.outfits) {
        outfit.roleId = role.id
        outfit.key = outfitKey(role, outfit)
      }
    return {
      roles,
      directory: version === 2 ? { revision: reply.revision, scenes: reply.scenes } : null
    }
  }
  async function prepare(item, leases) {
    const asset = item.presentation?.model ?? { id: item.id }
    const saved = find(asset)
    if (saved && isComplete(saved, await verify(inventory([saved])))) {
      const sameMapping = saved.presentation?.mapping?.id === item.presentation?.mapping?.id
      const motions = sameMapping
        ? saved.motions
        : await client.performance.getLocalStageMotions(item.presentation)
      return { record: { ...saved, ...item, motions, last: Date.now() }, requests: [] }
    }
    const lease = await client.assets.access(
      asset,
      undefined,
      undefined,
      item.presentation ? { modelManifest: true } : { offlineFile: true }
    )
    leases.push(lease.leaseId)
    const last = Date.now()
    if (!item.presentation) {
      if (!lease.file) throw Error('缺少图片的离线清单，请更新电脑端。')
      if (onDemand) await verify({ [lease.file.digest]: lease.file.size })
      return {
        record: { ...item, file: lease.file, last },
        requests: [{ ...lease.file, url: lease.url }]
      }
    }
    const { manifest } = lease
    if (lease.local)
      return {
        record: {
          ...item,
          manifest,
          motions: await client.performance.getLocalStageMotions(item.presentation),
          last
        },
        requests: []
      }
    if (manifest?.version !== 1 || !manifest.files || !manifest.entry)
      throw Error(item.name + ' 缺少完整的模型清单。')
    const motions = await client.performance.getLocalStageMotions(item.presentation)
    const requests = [{ ...manifest.entry, url: lease.url }]
    const ticket = lease.url.match(/^.*\/api\/v1\/assets\/[\w-]{32}\//)?.[0]
    for (const [path, file] of Object.entries(manifest.files)) {
      const url = new URL(path, lease.url)
      if (!ticket || !url.href.startsWith(ticket)) throw Error('模型引用超出了授权范围。')
      requests.push({ ...file, url: url.href })
    }
    if (onDemand) await verify(inventory([{ manifest }]))
    return { record: { ...item, manifest, motions, last }, requests }
  }
  async function storeFiles(files) {
    const waits = []
    const batch = []
    for (const file of files) {
      if (transfers.has(file.digest)) waits.push(transfers.get(file.digest))
      else batch.push(file)
    }
    if (batch.length) {
      const task = call('stageDownload', { files: batch })
        .then(() => {
          for (const file of batch) available[file.digest] = file.size
        })
        .finally(() => {
          for (const file of batch) transfers.delete(file.digest)
        })
      for (const file of batch) transfers.set(file.digest, task)
      waits.push(task)
    }
    await Promise.all(waits)
  }
  async function collect(items, estimate = false, interrupted = () => false, checkpoint) {
    const leases = []
    try {
      const records = [],
        pending = new Map()
      for (const item of items) {
        if (interrupted()) return null
        const { record, requests } = await prepare(item, leases)
        records.push(record)
        for (const file of requests)
          if (available[file.digest] !== file.size) pending.set(file.digest, file)
      }
      inventory(records)
      const additions = [...pending.values()]
      const size = additions.reduce((total, file) => total + file.size, 0)
      if (estimate) return size
      if (size && size + 8388608 > free)
        throw Error('空间不足，还需要约 ' + Math.ceil(size / 1000000) + ' MB。请清理后重试。')
      const batch = checkpoint ? 1 : 8
      for (let i = 0; i < additions.length; i += batch) {
        if (checkpoint) await checkpoint(additions[i])
        if (interrupted()) return null
        for (const record of records)
          if (record.presentation)
            progress.set(record.presentation.model.id, { done: i, total: additions.length })
        if (!checkpoint) update({ status: '正在下载 ' + i + ' / ' + additions.length + ' 个文件' })
        await storeFiles(additions.slice(i, i + batch))
      }
      return records
    } finally {
      for (const item of items) if (item.presentation) progress.delete(item.presentation.model.id)
      await Promise.all(leases.map((id) => client.assets.releaseAccess(id).catch(() => {})))
    }
  }
  function merge(index, records) {
    const models = new Map(index.models.map((m) => [m.key, m]))
    const images = new Map(index.images.map((i) => [i.id, i]))
    for (const record of records) {
      if (record.manifest) models.set(record.key, record)
      else
        images.set(record.id, {
          ...record,
          avatar: !!record.avatar && images.get(record.id)?.avatar !== false
        })
    }
    return { ...index, models: [...models.values()], images: [...images.values()] }
  }
  async function sync(epoch) {
    const stale = () => state.legacy || epoch !== sequence
    if (stale()) return
    const index = await open()
    const { roles, directory } = await catalog()
    if (stale()) return
    const scene = resolveScene(roles, selected)
    const items = requestedItems(roles, scene)
    if (directory && directory.revision !== index.directory?.revision) {
      // 目录是正式选择的证据，不能因新服装暂时缺文件而继续选用已经删除的服装。
      await commit({ ...index, roles, directory }, false)
    }
    const shown = () =>
      items.filter((item) => item.presentation && appeared.has(item.presentation.model.id))
    const current = await collect(items, false, stale)
    if (stale()) {
      if (connected && !state.legacy) {
        for (const item of shown()) deferred.set(item.key, item)
        resumeDeferred()
      }
      return
    }
    if (!current) return
    for (const item of current) if (item.key) deferred.delete(item.key)
    const scenes = [
      scene,
      ...index.scenes.filter(
        (old) =>
          JSON.stringify(old.actors) !== JSON.stringify(scene.actors) ||
          old.background !== scene.background
      )
    ]
    let next = merge({ ...index, roles, scenes, directory }, current)
    // 优先切换当前舞台。未完成的整套下载和旧版仍保留到对应角色核对完成。
    await commit(next, false)
    const unseen = index.pins.filter((id) => !roles.some((r) => r.id === id))
    for (const role of roles.filter((r) => index.pins.includes(r.id))) {
      const records = await collect(roleItems(role), false, stale)
      if (!records || stale()) return
      next = merge(next, records)
      await commit(next, false)
    }
    const avatars = roles
      .filter((r) => scene.actors.some((a) => a.id === r.id))
      .flatMap((r) => r.avatars.map(({ id }) => ({ id, avatar: true })))
    if (avatars.length) {
      const images = await collect(avatars, false, stale)
      if (!images || stale()) return
      next = merge(next, images)
    }
    if (stale()) return
    const known = new Set(roles.flatMap((r) => r.outfits.map((o) => o.key)))
    next.models = next.models.filter((m) => known.has(m.key) || pinned(next, m))
    next.scenes = next.scenes.filter((scene) =>
      scene.actors.every((a) => roles.some((r) => r.id === a.id))
    )
    await commit(compactIndex(next))
    update({ missing: 0, problem: unseen.length ? '部分完整下载的角色已从电脑移除。' : '' })
  }
  // 每批结束时让出队列。只有已绘制首帧的旧角色在新舞台之后继续补齐。
  function resumeDeferred() {
    if (resuming || !deferred.size || !connected || state.legacy) return
    resuming = true
    void run(async () => {
      const epoch = sequence
      const stale = () => !connected || state.legacy || epoch !== sequence
      while (deferred.size && !stale()) {
        const [key, item] = deferred.entries().next().value
        deferred.delete(key)
        if (!state.index.roles.some((role) => role.outfits.some((o) => o.key === key))) continue
        const records = await collect([item], false, stale)
        if (stale()) {
          if (connected && !state.legacy) deferred.set(key, item)
          break
        }
        if (records) await commit(compactIndex(merge(state.index, records)), false)
      }
    }, true).finally(() => {
      resuming = false
      resumeDeferred()
    })
  }
  function select(next) {
    selected = next
    const epoch = ++sequence
    return run(() => (epoch === sequence ? sync(epoch) : undefined))
  }
  async function pin(id, active) {
    return run(async () => {
      let index = await open()
      if (!active) {
        index.pins = index.pins.filter((key) => key !== id)
        return commit(compactIndex(index))
      }
      if (!index.pins.includes(id)) {
        index.pins.push(id)
        await commit(index, false)
      }
      const { roles, directory } = await catalog()
      const role = roles.find((r) => r.id === id)
      if (!role) throw Error('电脑端已移除这个角色。')
      const records = await collect(roleItems(role))
      await commit(compactIndex(merge({ ...index, roles, directory }, records)))
    })
  }
  const library = {
    auxiliary,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => state,
    setLegacy(legacy) {
      sequence++
      if (legacy) library.downloads.interrupt()
      update({ legacy })
      if (!legacy && connected) void library.retry()
    },
    open,
    select,
    setCapabilities(next) {
      if (
        capabilities.has('offline-history') !== next.has('offline-history') ||
        !next.has('offline-history')
      )
        library.history?.setLegacy?.(!next.has('offline-history'))
      capabilities = next
      library.history?.setCapabilities?.(next)
    },
    attach(value, connection) {
      client = value
      if (connection) {
        closeSources = installSources(
          client.assets,
          local,
          (hold) => (onDemand ? call('stageRelease', { hold }) : undefined),
          connection,
          async (remote, hold) => {
            if (!onDemand) return false
            await call('stageHold', { hold, files: inventory([remote]) })
            return true
          }
        )
      }
    },
    close() {
      connected = false
      voiceEpoch++
      deferred.clear()
      closeSources?.()
      sequence++
      library.downloads.interrupt()
    },
    firstFrame(id, elapsed) {
      if (Number.isFinite(elapsed)) traceConnection('模型首帧', 'ok', elapsed)
      appeared.add(id)
      if (appeared.size > 32) appeared.delete(appeared.values().next().value)
    },
    progress(id) {
      return progress.get(id)
    },
    async missing(items) {
      const missing = []
      for (const item of items) {
        const hit = await library.available(item.presentation?.model ?? item)
        if (!hit) missing.push(item)
      }
      return missing
    },
    async available(asset) {
      const item = find(asset)
      return !!item && isComplete(item, await verify(inventory([item])))
    },
    async prefetch(items) {
      if (state.legacy || !connected) return
      const epoch = voiceEpoch
      const stale = () => epoch !== voiceEpoch || !connected || state.legacy
      const fresh = items.filter((item) => !prefetching.has(item.id))
      for (const item of fresh) prefetching.add(item.id)
      // 传输与模型补齐并行。已校验的前缀可以立即播放，持有到串行提交完成。
      const commits = []
      const staged = []
      try {
        for (let i = 0; i < fresh.length && !stale(); i += 8) {
          const batch = fresh.slice(i, i + 8)
          await Promise.allSettled(
            batch.map(async (item) => {
              if ((await library.available(item)) || stale()) return
              const [record] = (await collect([item], false, stale)) ?? []
              if (!record) return
              const hold = randomUuid()
              if (!isComplete(record, await verify(inventory([record]), hold))) return
              pendingAudio.set(item.id, record)
              staged.push({ record, hold })
            })
          )
          if (staged.length) {
            const additions = staged.splice(0)
            commits.push(
              run(async () => {
                if (!state.legacy)
                  await commit(
                    compactIndex(
                      merge(
                        state.index,
                        additions.map((a) => a.record)
                      )
                    ),
                    false
                  )
              }, true).finally(async () => {
                for (const { record, hold } of additions) {
                  pendingAudio.delete(record.id)
                  if (onDemand) await call('stageRelease', { hold }).catch(() => {})
                }
              })
            )
          }
        }
        await Promise.allSettled(commits)
      } finally {
        for (const item of fresh) prefetching.delete(item.id)
      }
    },
    observe(flow) {
      const stopHistory = library.history.observe(flow, client, library.media)
      let previous, characters, timer
      function refresh() {
        const state = flow.getSnapshot()
        const chat = state.snapshot?.chat
        if (
          library.getSnapshot().legacy ||
          !connected ||
          state.loading ||
          state.snapshot?.local ||
          state.snapshot?.participantIssue ||
          (state.target.chatId && chat?.id !== state.target.chatId)
        )
          return
        const ids = chat?.characterIds ?? [state.target.characterId]
        if (!ids.length || !ids[0]) return
        const actors = ids.map((id) => {
          const settings = chat?.meta.settings.characters[id]
          const draft = chat ? null : state.draftOutfit
          const formId =
            settings?.formId ??
            draft?.formId ??
            state.characters.find((r) => r.id === id)?.defaultFormId
          return { id, formId, modelId: settings?.modelOverrides?.[formId] ?? draft?.model?.id }
        })
        const background = chat ? chat.meta.settings.presentation.background : state.draftBackground
        const next = { actors, background: background?.id ?? null }
        const key = JSON.stringify(next)
        if (key === previous && characters === state.characters) return
        previous = key
        characters = state.characters
        clearTimeout(timer)
        timer = setTimeout(() => select(next), 150)
      }
      const stop = flow.subscribe(refresh)
      const unwatch = client.observeConnection((value) => {
        if (!value.connected) {
          sequence++
          voiceEpoch++
          appeared.clear()
          deferred.clear()
          library.downloads.interrupt()
        }
        if (value.connected && !connected) {
          previous = null
          if (flow.getSnapshot().snapshot?.local || flow.getSnapshot().settings?.local)
            void flow.refresh().catch((error) => update({ problem: error.message }))
        }
        connected = value.connected
        if (connected) refresh()
        else clearTimeout(timer)
      })
      return () => {
        stop()
        unwatch()
        connected = false
        library.downloads.interrupt()
        stopHistory()
        clearTimeout(timer)
      }
    },
    async retry() {
      if (state.legacy) return
      if (selected) await select(selected)
      if (!library.history) return
      await library.history.retry()
      await library.media()
    },
    estimate: (id) =>
      run(async () => {
        await open()
        const { roles } = await catalog()
        const role = roles.find((r) => r.id === id)
        if (!role) throw Error('未找到角色。')
        return collect(roleItems(role), true)
      }),
    pin,
    configure: (limit, clear = false) =>
      run(async () => {
        const index = await open()
        await commit(compactIndex({ ...index, limit }, clear))
        if (clear) await auxiliary.clear()
      }),
    stats(index) {
      const total = bytes(inventory(contents(index)))
      const manual = bytes(inventory(contents(index).filter((item) => pinned(index, item))))
      return { manual, automatic: total - manual }
    },
    localUrl: (file) => base + file.digest,
    media: () =>
      run(async () => {
        if (state.legacy) return
        const ids = new Set()
        const { chats, recent = [], pins = {} } = library.history.current()
        const assets = historyAssets(state.index, chats, pins)
        for (const id of recent) {
          const chat = chats.find((c) => c.id === id)
          for (const row of [...(chat?.rows ?? [])].reverse()) {
            if (row.audio && pins[id] !== 'text') ids.add(row.audio)
            for (const file of row.files ?? [])
              if (file.type?.startsWith('image/') || /\.(png|webp|jpe?g|gif)$/i.test(file.name))
                ids.add(file.id)
          }
        }
        const historyFiles = [...assets.keys()]
        const index = { ...state.index, historyFiles }
        const present = new Set([
          ...index.models.map((m) => 'model:' + m.presentation.model.id),
          ...index.images.map((i) => 'file:' + i.id)
        ])
        const needed = [...assets.entries()]
          .filter(([key]) => !present.has(key))
          .map(([, asset]) => asset)
        const missing = [...ids]
          .filter((id) => !assets.has('file:' + id) && !index.images.some((item) => item.id === id))
          .slice(0, 32)
        if (
          !missing.length &&
          !needed.length &&
          JSON.stringify(historyFiles) === JSON.stringify(state.index.historyFiles ?? []) &&
          !index.images.some((item) => item.media && !ids.has(item.id) && !pinned(index, item))
        )
          return
        const records = []
        let failures = 0
        for (const item of needed) {
          if (state.legacy) return
          try {
            records.push(...(await collect([item])))
          } catch {
            failures++
          }
        }
        if (failures) update({ problem: failures + ' 项历史资源暂未下载，联网后请重试。' })
        for (const id of missing) {
          if (state.legacy) return
          try {
            records.push(...(await collect([{ id, media: true }])))
          } catch {
            continue
          }
        }
        if (state.legacy) return
        const next = merge(index, records)
        // 完整历史更换模型后，仅淘汰已经退出目录且不再被舞台、角色或其他会话使用的旧包。
        const known = new Set(index.roles.flatMap((r) => r.outfits.map((o) => o.key)))
        if (!failures)
          next.models = next.models.filter(
            (m) =>
              known.has(m.key) ||
              pinned(next, m) ||
              index.scenes[0]?.actors.some((a) => a.key === m.key) ||
              !state.index.historyFiles?.includes('model:' + m.presentation.model.id)
          )
        next.images = next.images.filter(
          (item) => !item.media || ids.has(item.id) || pinned(next, item)
        )
        await commit(compactIndex(next))
      }, true),
    cache: {
      ...auxiliary,
      overview: async () => ({ limitBytes: state.index.limit }),
      async read(file, load, signal, address) {
        signal.throwIfAborted()
        if (state.legacy && !address?.startsWith(base))
          return auxiliary.read(file, load, signal, address)
        if (file.image) {
          const image = state.index.images.find((i) => 'background:' + i.id === file.digest)
          if (!image && file.digest.startsWith('background:')) return load(signal)
          if (!image) return auxiliary.read(file, load, signal)
          const response = await fetch(base + image.file.digest, { signal })
          if (!response.ok) return load(signal)
          return new Blob([await response.arrayBuffer()], { type: image.file.type })
        }
        if (!base) return load(signal)
        if (onDemand && !address?.startsWith(base)) await verify({ [file.digest]: file.size })
        if (!onDemand && address?.startsWith(base) && available[file.digest] !== file.size)
          throw Error('离线文件已失效，请重新同步。')
        if (
          available[file.digest] !== file.size &&
          address?.startsWith(location.origin + '/media/') &&
          !address.includes('/previews/')
        ) {
          try {
            await storeFiles([{ ...file, url: address }])
          } catch {
            return load(signal)
          }
        }
        if (!address?.startsWith(base) && available[file.digest] !== file.size) return load(signal)
        const response = await fetch(base + file.digest, { signal })
        if (!response.ok) return load(signal)
        return response.arrayBuffer()
      }
    }
  }
  library.downloads = createChatDownloads({
    verify,
    library,
    run,
    update,
    prepare,
    collect,
    inventory,
    release: (id) => client.assets.releaseAccess(id),
    available: () => available,
    free: () => free,
    async install(projection, records) {
      const index = merge(state.index, records)
      index.historyFiles = [...historyAssets(index, projection.chats, projection.pins).keys()]
      await commit(compactIndex(index), true, projection)
    }
  })
  return library
}
