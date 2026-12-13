import { resolveModelCatalog } from './model-catalog.js'
import { requireValue } from '../core/support.js'

/**
 * 已导入的 Live2D 包和独立标注以资源 ID 标识内容。可变的工作区文件与按路径登记的
 * 外部文件直接解析。缓存仅保留派生数据，不保留资源租约、客户端 URL 或渲染实例。
 */
export class ModelCatalogCache {
  constructor(assets, limit = 128, resolve = resolveModelCatalog) {
    this.assets = assets
    this.limit = limit
    this.resolve = resolve
    this.entries = new Map()
    this.loading = new Map()
    this.stop = assets.collector.observeUnavailable((id) => this.invalidate(id))
  }

  invalidate(id) {
    for (const table of [this.entries, this.loading]) {
      for (const [key, entry] of table) {
        if (entry.ids.includes(id)) table.delete(key)
      }
    }
  }

  /** @param {import('../../shared/contracts/presentation.js').ModelPresentation} presentation 模型与标注。
   * @param {boolean} timed 是否解析台词时长。
   * @returns {Promise<import('./model-catalog.js').ModelCatalog>} 每次调用独立的目录副本。
   */
  async get(presentation, timed = false) {
    const { model, mapping } = presentation
    const ids = mapping ? [model.id, mapping.id] : [model.id]
    const key = JSON.stringify([model.id, mapping?.id ?? null, timed])
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return structuredClone(hit.catalog)
    }
    let entry = this.loading.get(key)
    if (!entry) {
      entry = { ids }
      this.loading.set(key, entry)
      // 解析全程保护模型及显式标注。回收或关闭后，迟到的结果不能写回缓存。
      entry.promise = this.assets
        .using([model, mapping], async () => {
          const state = await this.assets.state()
          const reusable = ids.every(
            (id) => state.assets[id]?.purpose !== 'workspace' && !state.locations[id]?.registered
          )
          const catalog = await this.resolve(this.assets, presentation, timed ? new Map() : null)
          requireValue(this.loading.get(key) === entry, 'asset_unavailable')
          if (reusable && !catalog.problems.length) {
            this.entries.set(key, { ids, catalog })
            if (this.entries.size > this.limit)
              this.entries.delete(this.entries.keys().next().value)
          }
          return catalog
        })
        .finally(() => {
          if (this.loading.get(key) === entry) this.loading.delete(key)
        })
    }
    return structuredClone(await entry.promise)
  }

  close() {
    this.stop()
    this.entries.clear()
    this.loading.clear()
  }
}
