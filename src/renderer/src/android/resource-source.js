import { traceConnection } from './connectivity.js'
import { randomUuid } from '../host/random.js'

/** @typedef {{leaseId:string,url:string,manifest?:object,file?:object}} ResourceSource 一个消费者的句柄。 */

/**
 * @param {object} api 已安装续租的资源接口。
 * @param {Function} local 尝试在当前电脑分区内校验并持有文件。
 * @param {Function} releaseLocal 释放本机引用。
 * @param {object} connection 当前电脑的连接状态。
 * @param {Function} [protect] 请求期间保护已发布的分片。
 * @returns {Function} 关闭页面时清理尚未释放的句柄。
 */
export function installSources(api, local, releaseLocal, connection, protect) {
  const acquire = api.access
  const release = api.releaseAccess
  const tasks = new Map()
  const handles = new Map()
  let closed = false
  async function drop(id) {
    const task = handles.get(id)
    if (!task) {
      if (!id?.startsWith('source:')) return release(id)
      return
    }
    handles.delete(id)
    task.users.delete(id)
    if (task.users.size) return
    if (tasks.get(task.key) === task) tasks.delete(task.key)
    if (task.value?.local) return releaseLocal(task.token)
    if (task.value?.leaseId) {
      try {
        return await release(task.value.leaseId)
      } finally {
        if (task.protected) await releaseLocal(task.token)
      }
    }
  }
  async function resolve(task, asset, options) {
    const cached = await local(asset, task.token, options)
    if (cached) return { ...cached, local: true }
    if (connection.offline || closed) throw Error('本机暂无完整副本，连接电脑后可加载。')
    const remote = await acquire(
      asset,
      (next) => {
        task.value = next
        for (const [leaseId, user] of task.users) user.changed?.({ ...next, leaseId })
      },
      (problem) => {
        if (tasks.get(task.key) === task) tasks.delete(task.key)
        for (const user of task.users.values()) user.lost?.(problem)
      },
      options
    )
    task.value = remote
    if (protect && (remote.manifest?.version === 1 || remote.file))
      task.protected = await protect(remote, task.token)
    return remote
  }
  api.access = async (asset, changed, lost, options) => {
    if (closed) throw Error('当前电脑已断开。')
    const key = JSON.stringify([asset.id, !!options?.modelManifest, !!options?.offlineFile])
    const id = 'source:' + randomUuid()
    let task = tasks.get(key)
    if (task?.value && !task.value.local && connection.offline) task = null
    if (!task) {
      task = { key, assetId: asset.id, token: id, users: new Map() }
      tasks.set(key, task)
      const start = performance.now()
      task.ready = resolve(task, asset, options).then((value) => {
        traceConnection('资源', value.local ? '本机' : '远端', performance.now() - start)
        task.value = value
      })
    }
    handles.set(id, task)
    task.users.set(id, { changed, lost })
    try {
      await task.ready
      if (closed) throw Error('当前电脑已断开。')
      return { ...task.value, leaseId: id }
    } catch (error) {
      await drop(id)
      throw error
    }
  }
  api.releaseAccess = drop
  function close() {
    closed = true
    for (const [id, task] of handles) void task.ready.then(() => drop(id)).catch(() => {})
  }
  // 已出场的远端实例继续持有自己的地址。新实例应优先核验刚刚补齐的本机包。
  close.published = (ids) => {
    for (const [key, task] of tasks)
      if (!task.value?.local && ids.has(task.assetId)) tasks.delete(key)
  }
  return close
}
