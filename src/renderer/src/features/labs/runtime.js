/**
 * @typedef {{stage:import('react').RefObject<import('../home/stage-controller.js').StageController|null>}} OverlayProps
 * @typedef {{dispose:()=>void|Promise<void>, Overlay?:import('react').ComponentType<OverlayProps>}} RunningExperiment
 * @typedef {object} Experiment
 * @property {string} id 用于设备偏好和侧栏导航的稳定标识。
 * @property {string} title 显示名称。
 * @property {string} description 卡片说明。
 * @property {import('lucide-react').LucideIcon} Icon 卡片与侧栏共用的图标。
 * @property {()=>Promise<{default:import('react').ComponentType}>} [loadSettings] 不依赖运行实例的独立配置页。
 * @property {'device'|'shared'} scope 生效范围。
 * @property {'immediate'|'restart'} activation 生效时机。
 * @property {boolean} defaultEnabled 默认启用状态。
 * @property {(host:object)=>boolean} [available] 可用条件。
 * @property {()=>Promise<{start:(signal:AbortSignal)=>RunningExperiment|Promise<RunningExperiment>}>} load 仅在运行时加载。
 *
 * @typedef {{read:(id:string)=>boolean|undefined,write:(id:string,value:boolean)=>Promise<void>,subscribe?:(id:string,receive:(value:boolean)=>void)=>()=>void}} ExperimentPreferences
 */

/** @param {import('../../host/platform.js').PreferenceStore} store 设备持久化。 @returns {ExperimentPreferences|undefined} 仅保存明确的布尔值。 */
export function deviceExperiments(store) {
  if (!store.saveItem) return undefined
  return {
    read(id) {
      try {
        const value = JSON.parse(store.getItem('lab.' + id) ?? 'null')
        if (typeof value === 'boolean') return value
      } catch {
        /* 单项损坏时使用该实验的默认值。 */
      }
    },
    async write(id, value) {
      await store.saveItem('lab.' + id, JSON.stringify(value))
    }
  }
}

/**
 * 每个实验分别排队。变更意图立即取消旧加载，后续启用要等旧实例释放。
 * @param {Experiment[]} definitions 随应用打包的实验。
 * @param {{device?:ExperimentPreferences,shared?:ExperimentPreferences,host:object}} options 共享实验必须有后端确认和订阅。
 * @returns {object} 供主页和设置共同订阅的控制器。
 */
export function createLaboratory(definitions, { device, shared, host }) {
  const listeners = new Set()
  const items = new Map()
  let mounted = false
  let snapshot = []
  for (const definition of definitions) {
    const { scope, id } = definition
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || items.has(id)) throw new Error('实验标识无效或重复')
    if (definition.available && !definition.available(host)) continue
    if (scope === 'shared' && !shared?.subscribe) continue
    const store = scope === 'device' ? device : shared
    if (!store) continue
    const enabled = store.read(id) ?? definition.defaultEnabled
    items.set(id, {
      definition,
      store,
      enabled,
      boot: enabled,
      desired: enabled,
      task: Promise.resolve(),
      generation: 0
    })
  }
  function publish() {
    snapshot = Array.from(items.values(), (item) => ({
      definition: item.definition,
      desired: item.desired,
      active: Boolean(item.running),
      busy: Boolean(item.busy),
      pendingRestart: item.definition.activation === 'restart' && item.enabled !== item.boot,
      error: item.error,
      Overlay: item.running?.Overlay
    }))
    for (const notify of listeners) notify()
  }
  async function reconcile(item, version, save) {
    const { definition, store } = item
    const current = () => version === item.generation
    if (!current()) return
    try {
      const desired = item.desired
      if (save && desired !== item.enabled) {
        // 后端可能在写入返回前回送同一个值，不要让回声覆盖用户紧接着的第二次切换。
        item.writing = desired
        try {
          await store.write(definition.id, desired)
          if (!item.remoteChanged) item.enabled = desired
        } finally {
          item.writing = undefined
          item.remoteChanged = false
        }
      }
      if (!current()) return
      const shouldRun = mounted && (definition.activation === 'restart' ? item.boot : item.enabled)
      if (!shouldRun && item.running) {
        await item.running.dispose()
        item.running = null
      }
      if (shouldRun && !item.running) {
        const controller = new AbortController()
        item.loading = controller
        const mod = await definition.load()
        if (!current()) return
        const instance = await mod.start(controller.signal)
        if (!current()) await instance.dispose()
        else item.running = instance
      }
    } catch (error) {
      if (current()) item.error = error?.message || '未能更新实验，请重试。'
    } finally {
      item.loading = null
      if (current()) {
        item.busy = false
        publish()
      }
    }
  }
  function schedule(item, save) {
    const version = ++item.generation
    item.loading?.abort()
    item.busy = true
    item.error = null
    item.task = item.task.then(() => reconcile(item, version, save))
    publish()
    return item.task
  }
  publish()
  return {
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    getSnapshot: () => snapshot,
    start() {
      mounted = true
      for (const item of items.values()) {
        item.unsubscribe = item.store.subscribe?.(item.definition.id, (value) => {
          if (typeof value !== 'boolean' || value === item.writing) return
          if (item.writing !== undefined) item.remoteChanged = true
          if (item.enabled === value && item.desired === value) return
          item.enabled = item.desired = value
          void schedule(item, false)
        })
        void schedule(item, false)
      }
      return () => {
        mounted = false
        for (const item of items.values()) {
          item.unsubscribe?.()
          void schedule(item, false)
        }
      }
    },
    change(id, value) {
      const item = items.get(id)
      if (!mounted || !item || typeof value !== 'boolean') return
      item.desired = value
      return schedule(item, true)
    }
  }
}
