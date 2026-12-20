import { LEASE_BATCH_SIZE } from '../../../shared/contracts/assets.js'

/** 合并同一轮申请或释放，逐项交付结果。单项调用保留原有的传输接口。 */
function coalesce(send, BackendError) {
  let pending = []
  async function flush() {
    const jobs = pending
    pending = []
    try {
      const results = await send(jobs.map((job) => job.item))
      if (!Array.isArray(results) || results.length !== jobs.length) throw Error('租约响应不完整。')
      jobs.forEach(({ resolve, reject }, i) => {
        const { problem, value } = results[i]
        if (problem) reject(new BackendError(problem))
        else resolve(value)
      })
    } catch (error) {
      for (const job of jobs) job.reject(error)
    }
  }
  return (item) =>
    new Promise((resolve, reject) => {
      if (!pending.length)
        queueMicrotask(() => {
          if (pending.length) void flush()
        })
      pending.push({ item, resolve, reject })
      if (pending.length === LEASE_BATCH_SIZE) void flush()
    })
}

/**
 * 页面持有稳定句柄，重新申请后只有服务端凭证和 URL 变化。只有显式过期才重建，
 * 短暂断网继续保留原凭证，释放或关闭后迟到的响应不能重新登记。
 * @param {object} api 业务客户端的资源接口。
 * @param {Function} call 受控后端调用。
 * @param {typeof import('./client.js').BackendError} BackendError 客户端错误类型。
 */
export function installResourceLeases(api, call, BackendError) {
  const active = new Map()
  const listeners = new Set()
  const problems = new Map()
  let closed = false
  let timer
  let renewing
  const request = (method, ...args) => call('assets', method, args)
  const acquire = coalesce(async (items) => {
    if (items.length === 1) return [{ value: await request('access', items[0]) }]
    return request('accessBatch', items)
  }, BackendError)
  const release = coalesce(async (items) => {
    if (items.length === 1 && items[0].kind === 'access')
      return [{ value: await request('releaseAccess', items[0].id) }]
    return request('releaseLeases', items)
  }, BackendError)
  function ensureOpen() {
    if (closed)
      throw new BackendError({ code: 'client_closed', message: '客户端已关闭。', retryable: false })
  }
  function publish() {
    const values = [...problems.values()]
    for (const listener of listeners) {
      try {
        listener(structuredClone(values))
      } catch {
        /* 其它页面仍需收到通知。 */
      }
    }
    return structuredClone(values)
  }
  function forget(kind, id) {
    const key = kind + ':' + id
    const entry = active.get(key)
    active.delete(key)
    if (problems.delete(key)) publish()
    if (!active.size) {
      clearInterval(timer)
      timer = null
    }
    return entry?.remote ?? id
  }
  function track(kind, id, extra) {
    if (closed) {
      void release({ kind, id }).catch(() => {})
      ensureOpen()
    }
    const key = kind + ':' + id
    active.set(key, { kind, id, key, remote: id, ...extra })
    if (!timer) {
      timer = setInterval(() => void api.renewResources().catch(() => {}), 60000)
      timer.unref?.()
    }
  }
  const current = (entry) => active.get(entry.key) === entry
  function failed(entry, error) {
    if (!current(entry)) return
    const problem = error.problem ?? {
      code: 'lease_renewal_failed',
      message: error.message,
      retryable: true
    }
    const lost =
      !problem.retryable &&
      ['asset_missing', 'asset_unavailable', 'asset_not_file'].includes(problem.code)
    if (lost) forget(entry.kind, entry.id)
    problems.set(entry.key, { kind: entry.kind, id: entry.id, problem })
    if (lost) {
      try {
        entry.onLost?.(problem)
      } catch {
        /* 页面已经卸载也不影响同批租约。 */
      }
    }
  }
  async function recover(entry) {
    const { kind, id, key } = entry
    const access = kind === 'access'
    const next = access
      ? await acquire(entry.asset)
      : await request('createDraft', [...entry.refs.values()])
    const remote = access ? next.leaseId : next.draftId
    if (!current(entry)) {
      await release({ kind, id: remote }).catch(() => {})
      return
    }
    entry.remote = remote
    problems.delete(key)
    if (access) entry.onChange?.({ ...next, leaseId: id })
  }
  async function renewBatch(entries) {
    let results
    try {
      const leases = entries.map(({ kind, remote }) => ({ kind, id: remote }))
      results = await request('renewLeases', leases)
      if (!Array.isArray(results) || results.length !== entries.length)
        throw Error('续租响应不完整。')
    } catch (error) {
      for (const entry of entries) failed(entry, error)
      return
    }
    await Promise.all(
      entries.map(async (entry, i) => {
        if (!current(entry)) return
        try {
          const { problem } = results[i]
          if (!problem) problems.delete(entry.key)
          else if (['lease_expired', 'asset_access_expired'].includes(problem.code))
            await recover(entry)
          else failed(entry, { problem })
        } catch (error) {
          failed(entry, error)
        }
      })
    )
  }
  api.renewResources = async () => {
    ensureOpen()
    if (!renewing) {
      const entries = [...active.values()]
      const batches = []
      for (let i = 0; i < entries.length; i += LEASE_BATCH_SIZE)
        batches.push(renewBatch(entries.slice(i, i + LEASE_BATCH_SIZE)))
      renewing = Promise.all(batches)
        .then(publish)
        .finally(() => {
          renewing = null
        })
    }
    return renewing
  }
  api.observeLeaseProblems = (listener) => {
    listeners.add(listener)
    listener(structuredClone([...problems.values()]))
    return () => listeners.delete(listener)
  }
  api.access = async (asset, onChange, onLost, options) => {
    ensureOpen()
    const item = { id: asset.id }
    if (options?.modelManifest) item.modelManifest = true
    if (options?.offlineFile) item.offlineFile = true
    const result = await acquire(item)
    track('access', result.leaseId, { asset: item, onChange, onLost })
    return result
  }
  api.accessBatch = (items) =>
    Promise.all(
      items.map(async (asset) => {
        try {
          return { value: await api.access(asset) }
        } catch (error) {
          return {
            problem: error.problem ?? {
              code: 'asset_access_failed',
              message: error.message,
              retryable: true
            }
          }
        }
      })
    )
  api.releaseAccess = (id) => release({ kind: 'access', id: forget('access', id) })
  api.createDraft = async (references = [], onLost) => {
    const draft = await request('createDraft', references)
    track('draft', draft.draftId, { refs: new Map(references.map((ref) => [ref.id, ref])), onLost })
    return draft
  }
  api.currentDraftId = (id) => active.get('draft:' + id)?.remote ?? id
  api.rememberDraftAssets = (id, refs) => {
    const entry = active.get('draft:' + id)
    if (entry) for (const ref of refs) entry.refs.set(ref.id, { id: ref.id })
  }
  api.renewDraft = (id) => request('renewDraft', api.currentDraftId(id))
  api.discardDraft = (id) => request('discardDraft', forget('draft', id))
  api.commitDraft = async (id, target) => {
    const result = await request('commitDraft', api.currentDraftId(id), target)
    if (result.released) forget('draft', id)
    return result
  }
  api.addDraftAssets = async (id, refs) => {
    await request('addDraftAssets', api.currentDraftId(id), refs)
    api.rememberDraftAssets(id, refs)
  }
  api.removeDraftAssets = async (id, refs) => {
    await request('removeDraftAssets', api.currentDraftId(id), refs)
    const entry = active.get('draft:' + id)
    if (entry) for (const ref of refs) entry.refs.delete(ref.id)
  }
  async function upload(source, options, file) {
    const draftId = api.currentDraftId(source.draftId)
    const info = await call('assets', 'upload', [{ ...source, draftId }], options, file)
    api.rememberDraftAssets(source.draftId, [info.asset])
    return info
  }
  api.uploadFile = (file, source, options) => upload(source, options, file)
  api.upload = (source) => upload(source)
  return () => {
    closed = true
    clearInterval(timer)
    for (const { kind, remote } of active.values())
      void release({ kind, id: remote }).catch(() => {})
    active.clear()
    problems.clear()
    listeners.clear()
  }
}
