import { writeJson } from '../core/support.js'

/** 已发布的子树可以直接复用，续租无需遍历所有资源的元数据。 */
function freezeTree(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value)) freezeTree(child)
  return Object.freeze(value)
}

/** 运行期引用与正式引用一起参与回收判断，落盘时仅保留可能跨重启的进程租约。 */
function persistentIndex(state) {
  const owners = { ...state.owners }
  const temporaryOwners = {}
  for (const [id, lease] of Object.entries(state.temporaryOwners)) {
    if (lease.processId) temporaryOwners[id] = lease
    else delete owners[id]
  }
  return { ...state, owners, temporaryOwners }
}

/**
 * 每个后端实例只有一份已发布的索引。写入方在资源队列内取得副本并提交，
 * 普通读取可在写盘期间继续使用上一版。首次加载失败后允许重试。
 */
export class AssetIndexStore {
  constructor(file, load) {
    this.file = file
    this.load = load
    this.edits = new WeakMap()
  }

  /** @returns {Promise<import('./interface.js').AssetIndex>} 只读快照，包含当前运行期持有者。 */
  async snapshot() {
    if (this.current) return this.current
    this.loading ??= this.load()
      .then((state) => {
        this.current = freezeTree(state)
        return this.current
      })
      .finally(() => {
        this.loading = null
      })
    return this.loading
  }

  /** 正式修改使用完整副本，临时操作只替换涉及的引用和租约，未触及的值保持冻结。 */
  async draft() {
    const base = await this.snapshot()
    const next = structuredClone(base)
    this.edits.set(next, { base, persistent: true })
    return next
  }

  /** 调用者须在同一次资源队列操作内完成修改，不能把普通持有者当作临时租约。 */
  async ownerDraft(owner, creating = false) {
    const state = await this.snapshot()
    const lease = Object.hasOwn(state.temporaryOwners, owner) && state.temporaryOwners[owner]
    if (!creating && (!lease || lease.processId)) return this.draft()
    const temporaryOwners = { ...state.temporaryOwners }
    if (lease) temporaryOwners[owner] = { ...lease }
    const next = { ...state, owners: { ...state.owners }, temporaryOwners }
    this.edits.set(next, { base: state, persistent: false })
    return next
  }

  /** 仅在原子替换成功后发布。进程绑定及解绑必须持久化，即使其它临时操作不写盘。 */
  async publish(state) {
    const edit = this.edits.get(state)
    if (!edit || edit.base !== this.current) throw new Error('资源索引副本已失效。')
    this.edits.delete(state)
    freezeTree(state)
    if (edit.persistent) await writeJson(this.file, persistentIndex(state))
    this.current = state
  }
}
