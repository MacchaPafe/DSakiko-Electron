/** @typedef {import('../../../shared/contracts/assets.js').ModelFile} ModelFile */
/** @typedef {{digest:string, image:true}} ImageFile 背景在首次下载前不知道大小，按实际内容计费。 */
/** @typedef {{limitBytes:number, usedBytes:number, entryCount:number, generation:number, clock:number}} CacheState 容量与文件变更在同一个事务内提交。 */
const defaults = { limitBytes: 256_000_000, usedBytes: 0, entryCount: 0, generation: 0, clock: 0 }

function openDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('bytes')
      db.createObjectStore('files').createIndex('lru', 'last')
      db.createObjectStore('settings')
    }
    let expired = false
    function fail(error) {
      expired = true
      clearTimeout(timeout)
      reject(error)
    }
    const timeout = setTimeout(() => fail(new Error('打开资源缓存超时。')), 2500)
    request.onerror = () => fail(request.error)
    request.onblocked = () => fail(new Error('请关闭其他 WebUI 页签后重试。'))
    request.onsuccess = () => {
      clearTimeout(timeout)
      if (expired) request.result.close()
      else resolve(request.result)
    }
  })
}

// 所有数据库请求均在 IDB 事件回调内排队；下载、解码和等待其它标签页不占用事务。
function transaction(db, mode, operation, initialLimit) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings', 'files', 'bytes'], mode)
    const settings = tx.objectStore('settings')
    const files = tx.objectStore('files')
    const bytes = tx.objectStore('bytes')
    const request = settings.get('state')
    let result
    tx.onabort = () => reject(tx.error ?? new Error('缓存事务已中断。'))
    tx.oncomplete = () => resolve(result)
    request.onsuccess = () => {
      const state = request.result ?? { ...defaults, limitBytes: initialLimit }
      function finish(value) {
        result = value
        if (mode === 'readwrite') settings.put(state, 'state')
      }
      function remove(key, size) {
        files.delete(key)
        bytes.delete(key)
        state.entryCount--
        state.usedBytes -= size
      }
      function trim(limit, done) {
        if (state.usedBytes <= limit) return done()
        const scan = files.index('lru').openCursor()
        scan.onsuccess = () => {
          const cursor = scan.result
          if (!cursor || state.usedBytes <= limit) return done()
          remove(cursor.primaryKey, cursor.value.size)
          cursor.continue()
        }
      }
      operation({ state, bytes, files, finish, trim, remove })
    }
  })
}

/**
 * 浏览器按服务端身份隔离文件及容量偏好，设备凭据始终留在独立的身份数据库。
 * @param {string} serverId 已认证的服务端身份。
 * @param {number} [initialLimit] 首次打开时的字节上限。
 * @returns {object} 异步资源缓存。存储不可用时读取直接回源，管理操作则向用户报告错误。
 */
export function createResourceCache(serverId, initialLimit = defaults.limitBytes) {
  // 保留既有数据库名，升级后继续使用已缓存的模型和用户设置。
  const name = 'dsakiko-models.' + serverId
  const listeners = new Set()
  const pending = new Map()
  let database
  // 写入方即使未打开设置页也应通知正在查看用量的其它标签页。
  let channel
  try {
    if (globalThis.BroadcastChannel) {
      channel = new BroadcastChannel(name)
      channel.onmessage = notify
    }
  } catch {
    // 浏览器限制页签通信时仍可手动刷新统计。
  }
  function notify() {
    for (const listener of listeners) listener()
  }
  function changed() {
    notify()
    channel?.postMessage('changed')
  }
  function subscribe(listener) {
    listeners.add(listener)
    listener()
    return () => listeners.delete(listener)
  }
  async function run(mode, operation) {
    if (!database) {
      database = openDatabase(name)
        .then((db) => {
          db.onversionchange = () => {
            db.close()
            database = null
          }
          db.onclose = () => {
            database = null
          }
          return db
        })
        .catch((error) => {
          database = null
          throw error
        })
    }
    const db = await database
    return transaction(db, mode, operation, initialLimit)
  }
  function overview() {
    return run('readonly', ({ state, finish }) => finish(state))
  }
  function lookup({ digest, size, image }) {
    return run('readwrite', ({ state, files, bytes, finish, remove }) => {
      const miss = () =>
        finish({
          generation: state.generation,
          save: state.limitBytes > 0 && (image || (size <= state.limitBytes && size > 0))
        })
      if (!state.limitBytes) return miss()
      const meta = files.get(digest)
      meta.onsuccess = () => {
        if (!meta.result) return miss()
        const request = bytes.get(digest)
        request.onsuccess = () => {
          const data = request.result
          const valid = image
            ? data instanceof Blob && data.size === meta.result.size
            : data instanceof ArrayBuffer && data.byteLength === size && meta.result.size === size
          if (!valid) {
            remove(digest, meta.result.size)
            return miss()
          }
          files.put({ size: meta.result.size, last: ++state.clock }, digest)
          finish({ data })
        }
      }
    })
  }
  async function store(file, data, generation) {
    const { digest } = file
    const size = file.image ? data.size : data.byteLength
    if (!size || (!file.image && size !== file.size)) return
    function write() {
      return run('readwrite', ({ state, files, bytes, finish, trim }) => {
        // 清空之前已发出的请求即便在另一标签页完成，也不能重新填满缓存。
        if (state.generation !== generation || size > state.limitBytes) return finish(false)
        const existing = files.get(digest)
        existing.onsuccess = () => {
          if (existing.result) return finish(false)
          trim(state.limitBytes - size, () => {
            files.put({ size, last: ++state.clock }, digest)
            bytes.put(data, digest)
            state.usedBytes += size
            state.entryCount++
            finish(true)
          })
        }
      })
    }
    try {
      if (await write()) changed()
    } catch (error) {
      if (error.name !== 'QuotaExceededError') throw error
      // 超出浏览器实际配额时，先独立提交回收，再尝试一次。
      await run('readwrite', ({ state, trim, finish }) => {
        if (state.generation !== generation) return finish()
        trim(Math.max(0, state.usedBytes - Math.max(size, state.usedBytes * 0.1)), finish)
      })
      changed()
      if (await write()) changed()
    }
  }
  async function configure({ limitBytes }) {
    if (!Number.isSafeInteger(limitBytes) || limitBytes < 0) throw new Error('无效的缓存上限。')
    await run('readwrite', ({ state, trim, finish }) => {
      state.limitBytes = limitBytes
      if (!limitBytes) state.generation++
      trim(limitBytes, finish)
    })
    changed()
  }
  async function clear() {
    await run('readwrite', ({ state, bytes, files, finish }) => {
      state.generation++
      state.usedBytes = state.entryCount = 0
      files.clear()
      bytes.clear()
      finish()
    })
    changed()
  }
  async function removeFile(digest) {
    await run('readwrite', ({ files, remove, finish }) => {
      const item = files.get(digest)
      item.onsuccess = () => {
        if (item.result) remove(digest, item.result.size)
        finish()
      }
    })
    changed()
  }
  /**
   * @param {ModelFile|ImageFile} file 文件身份。
   * @param {(signal:AbortSignal)=>Promise<ArrayBuffer|Blob>} load 通过当前票据或图库接口下载。
   * @param {AbortSignal} signal 单个使用者的生命周期。
   * @returns {Promise<ArrayBuffer|Blob>} 模型需要可写的独立字节，图片可共享不可变的 Blob。
   */
  async function read(file, load, signal) {
    signal.throwIfAborted()
    const { data, save, generation } = await lookup(file).catch(() => ({}))
    signal.throwIfAborted()
    if (data) return data
    if (!save) return load(signal)
    const key = generation + ':' + file.digest
    let job = pending.get(key)
    if (!job) {
      const controller = new AbortController()
      job = { controller, users: 0 }
      job.promise = load(controller.signal)
        .then(async (buffer) => {
          if (!controller.signal.aborted) await store(file, buffer, generation).catch(() => {})
          return buffer
        })
        .finally(() => {
          if (pending.get(key) === job) pending.delete(key)
        })
      pending.set(key, job)
    }
    job.users++
    function leave() {
      if (--job.users === 0) {
        job.controller.abort()
        if (pending.get(key) === job) pending.delete(key)
      }
    }
    signal.addEventListener('abort', leave, { once: true })
    try {
      const buffer = await job.promise
      signal.throwIfAborted()
      return file.image ? buffer : buffer.slice(0)
    } finally {
      signal.removeEventListener('abort', leave)
      if (!signal.aborted) leave()
    }
  }
  return { read, remove: removeFile, overview, configure, clear, subscribe }
}
