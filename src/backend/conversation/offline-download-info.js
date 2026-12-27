import { createHash } from 'node:crypto'

/**
 * @param {object} assets 本机资源管理器。
 * @param {object[]} rows 与手机相同的可见消息投影。
 * @param {object[]} scenes 当前舞台与可回放的历史场景。
 * @returns {Promise<object>} 仅返回内容标识和大小，不发放资源票据，不暴露路径。
 */
export async function offlineDownloadInfo(assets, rows, scenes) {
  const keys = new Set()
  for (const scene of scenes) {
    if (scene.background) keys.add('file:' + scene.background.id)
    for (const slot of scene.slots) {
      const model = slot.presentation?.model
      if (model) keys.add('model:' + model.id)
    }
  }
  for (const row of rows) {
    if (row.audio) keys.add('file:' + row.audio)
    for (const file of row.files ?? []) {
      if (file.type?.startsWith('image/') || /\.(png|webp|jpe?g|gif)$/i.test(file.name))
        keys.add('file:' + file.id)
    }
  }
  const objects = {}
  const sizes = {}
  // 单个旧资源缺少清单时保留客户端原有的按需检查，避免因此丢弃整个对话。
  for (const key of keys) {
    const asset = { id: key.slice(key.indexOf(':') + 1) }
    try {
      const info = await assets.inspect(asset)
      let files
      if (key.startsWith('model:')) {
        const { manifest } = await assets.modelMetadata(asset)
        if (manifest?.version !== 1) continue
        files = [manifest.entry, ...Object.values(manifest.files)]
      } else {
        if (!['avatar', 'chat-image', 'attachment', 'audio'].includes(info.purpose)) continue
        const bytes = await assets.read(asset)
        files = [
          { digest: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }
        ]
      }
      for (const file of files) sizes[file.digest] = file.size
      objects[key] = [...new Set(files.map((file) => file.digest))]
    } catch {
      continue
    }
  }
  return { objects, sizes }
}
