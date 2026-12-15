import path from 'node:path'
import { inspectModelFolder } from '../live2d-import/interface.js'
import { readJson, writeJson } from '../core/files.js'

/** 导入后的目录按不可变资源 ID 分开保存，避免每次持久化租约时重写全部动作的摘要。 */
export class ModelManifests {
  constructor(cacheRoot) {
    this.root = path.join(cacheRoot, 'live2d-manifests', 'v1')
    this.pending = new Map()
  }

  /**
   * @param {string} id 内部资源编号。
   * @param {string} directory 包根目录。
   * @param {string} entry 已验证的入口。
   * @param {import('../../shared/contracts/assets.js').ModelManifest} [known] 导入时已计算的清单。
   * @param {AbortSignal} [signal] 导入取消信号。
   * @returns {Promise<import('../../shared/contracts/assets.js').ModelManifest|undefined>} 缓存不可用时保留原有读取流程。
   */
  get(id, directory, entry, known, signal) {
    if (!this.pending.has(id)) {
      const task = this.load(id, directory, entry, known, signal)
        .catch(() => undefined)
        .finally(() => this.pending.delete(id))
      this.pending.set(id, task)
    }
    return this.pending.get(id)
  }

  async load(id, directory, entry, known, signal) {
    const file = path.join(this.root, id + '.json')
    if (!known) {
      const saved = await readJson(file).catch(() => null)
      if (saved?.version === 1 && saved.entry && saved.files && saved.revision) return saved
    }
    const manifest = known ?? (await inspectModelFolder(directory, signal, entry)).manifest
    await writeJson(file, manifest).catch(() => {})
    return manifest
  }
}
