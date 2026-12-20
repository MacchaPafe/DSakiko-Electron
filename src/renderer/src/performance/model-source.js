const readers = new WeakMap()
const decoder = new TextDecoder()
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }

// SDK 在动作首次播放时才加载文件。按 settings 实例分派，未登记的桌面模型仍走原 XHR。
async function cachedMember(context, next) {
  const read = readers.get(context.settings)
  if (!read || !['json', 'arraybuffer'].includes(context.type)) return next()
  const result = await read(context.url, context.type)
  if (result === undefined) return next()
  context.result = result
}

function validFile(file) {
  return /^[a-f0-9]{64}$/.test(file?.digest) && Number.isSafeInteger(file.size) && file.size > 0
}

/**
 * 资源地址只在该模型的租期内使用。文件身份来自服务端清单，不把票据或位置写入 IndexedDB。
 * @param {import('../host/platform.js').PlatformHost['resourceCache']} cache 当前后端的缓存。
 * @param {import('../../../shared/contracts/assets.js').ModelManifest} manifest 模型内容版本。
 * @param {string} url 入口地址。
 * @param {AbortSignal} signal 加载取消信号。
 * @param {boolean} [localOnly] 生成侧栏肖像时严禁在缺失资源时回源。
 * @returns {Promise<object|null>} 每个实例独立的读取与释放方法。
 */
export async function modelSource(cache, manifest, url, signal, localOnly = false) {
  if (!cache || manifest?.version !== 1 || !validFile(manifest.entry) || !manifest.files)
    return null
  const state = await cache.overview().catch(() => null)
  if (!state?.limitBytes) return null
  const controller = new AbortController()
  const lifetime = controller.signal
  const textures = new Map()
  const used = new Set()
  let settings
  let moc
  let networkFailed = false

  function close() {
    if (lifetime.aborted) return
    signal.removeEventListener('abort', close)
    controller.abort()
    if (settings) readers.delete(settings)
    for (const value of textures.values()) URL.revokeObjectURL(value)
    textures.clear()
    moc = null
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', close, { once: true })

  async function read(file, address, type) {
    used.add(file.digest)
    async function download(requestSignal) {
      if (localOnly) throw new Error('模型未缓存')
      try {
        const response = await fetch(address, { signal: requestSignal, redirect: 'error' })
        if (!response.ok) throw new Error('无法读取模型文件。')
        return await response.arrayBuffer()
      } catch (error) {
        networkFailed = true
        throw error
      }
    }
    const bytes = await cache.read(file, download, lifetime, localOnly ? undefined : address)
    lifetime.throwIfAborted()
    if (type !== 'json') return bytes
    try {
      return JSON.parse(decoder.decode(bytes))
    } catch {
      await cache.remove(file.digest).catch(() => {})
      return JSON.parse(decoder.decode(await download(lifetime)))
    }
  }
  function member(path, type) {
    if (path === settings.moc && moc) {
      const data = moc
      moc = null
      return data
    }
    if (localOnly && !validFile(manifest.files[path])) throw new Error('资源未缓存')
    if (!Object.hasOwn(manifest.files, path)) return
    const file = manifest.files[path]
    if (!validFile(file)) return
    return read(file, new URL(path, url).href, type)
  }
  async function prepare(json, { Live2DFactory, Live2DLoader }) {
    const runtime = Live2DFactory.findRuntime(json)
    settings = runtime.createModelSettings({ ...json, url })
    // PIXI 纹理绕过 Loader，且 resolveURL 必须同步返回。模型本体与所有纹理并行读取。
    const paths = [...new Set(settings.textures)]
    const [model, ...images] = await Promise.all(
      [settings.moc, ...paths].map((path) => member(path, 'arraybuffer'))
    )
    lifetime.throwIfAborted()
    moc = model
    for (const [i, path] of paths.entries()) {
      if (!images[i]) continue
      const type = imageTypes[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream'
      textures.set(path, URL.createObjectURL(new Blob([images[i]], { type })))
    }
    const resolve = settings.resolveURL.bind(settings)
    settings.resolveURL = (path) =>
      textures.get(path) ?? (localOnly ? 'about:blank' : resolve(path))
    if (!Live2DLoader.middlewares.includes(cachedMember))
      Live2DLoader.middlewares.unshift(cachedMember)
    readers.set(settings, member)
    return settings
  }
  async function invalidate() {
    await Promise.all([...used].map((key) => cache.remove(key).catch(() => {})))
  }
  return {
    entry: () => read(manifest.entry, url, 'json'),
    prepare,
    close,
    invalidate,
    canRetry: () => !networkFailed
  }
}
