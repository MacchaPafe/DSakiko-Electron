// 列表与大图使用不同缓存键。小图命中不进入原图访问和续租流程。
const width = 384
/** @param {string} id 不可变背景标识。 @returns {string} 独立的派生缓存键。 */
export function thumbnailKey(id) {
  return 'thumb:v1:' + width + ':' + id
}

/** @param {Blob} blob 可读背景。 @returns {Promise<Blob>} 小尺寸的静态预览。 */
async function reduceImage(blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, width / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && blob.size <= 100000) return blob
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve, reject) =>
      canvas.toBlob(
        (data) => (data ? resolve(data) : reject(Error('缩略图生成失败。'))),
        'image/webp',
        0.82
      )
    )
  } finally {
    bitmap.close()
  }
}

/** @param {object} client 当前电脑。 @param {object} cache 当前分区。 @param {string} id 不可变的背景 ID。 @param {AbortSignal} signal 单个缩略图的生命周期。 */
export function readThumbnail(client, cache, id, signal) {
  const file = { image: true, digest: thumbnailKey(id) }
  async function create(shared) {
    // 复用已有本机文件和正在进行的原图请求。远端票据随实际读取结束而释放。
    async function load(request) {
      const access = await client.assets.access({ id })
      try {
        const response = await fetch(access.url, { signal: request, redirect: 'error' })
        if (!response.ok) throw Error('背景读取失败。')
        return await response.blob()
      } finally {
        await client.assets.releaseAccess(access.leaseId).catch(() => {})
      }
    }
    const blob = await cache.read({ digest: 'background:' + id, image: true }, load, shared)
    shared.throwIfAborted()
    // 缺少解码或转码能力时复用已读到的原图，避免重新申请访问。
    return reduceImage(blob).catch(() => blob)
  }
  return cache.read(file, create, signal)
}
