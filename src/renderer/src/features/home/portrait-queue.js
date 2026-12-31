import { platformHost } from '../../host/platform.js'
import { createResourceCache } from '../../host/resource-cache.js'
import { stageModelKey } from '../../performance/stage-layout.js'
import { portraitVersion } from '../../performance/portrait-expression.js'

const tasks = []
let running = false
let desktopCache

// 浏览器沿用按后端隔离的缓存及其容量限制。桌面肖像单独限制在 12 MiB，不缓存完整模型。
/** @returns {object} 当前设备的静态肖像缓存。 */
export function portraitCache() {
  const remote = platformHost().resourceCache
  if (remote) return remote
  desktopCache ??= createResourceCache('local-portraits-v1', 12 * 1024 * 1024)
  return desktopCache
}

async function render(task, presentation, signal) {
  const { client } = task

  signal.throwIfAborted()
  const access = await client.assets.access(presentation.model, undefined, undefined, {
    modelManifest: Boolean(platformHost().resourceCache)
  })
  try {
    signal.throwIfAborted()
    const frame = await task.renderPortrait(access.url, signal, {
      cacheKey: JSON.stringify(['asset', presentation.model.id]),
      bounds: access.bounds ?? presentation.bounds,
      allowDownload: task.allowDownload,
      manifest: access.manifest
    })
    if (!frame) throw new Error('没有本地模型')
    if (frame.version !== portraitVersion) throw new Error('剪影渲染器版本已变化')
    return frame.image
  } finally {
    await client.assets.releaseAccess(access.leaseId).catch(() => {})
  }
}

async function readPortrait(task) {
  const { role, client, signal } = task
  // 不传会话形态与服装，由后端按角色的默认形态、默认模型解析。
  const { presentation } = await client.characters.getPresentation(role.id)
  signal.throwIfAborted()
  if (!presentation?.model) {
    task.clear()
    return
  }
  const digest = JSON.stringify([
    portraitVersion,
    role.id,
    role.defaultFormId,
    stageModelKey(presentation),
    Math.min(2, window.devicePixelRatio || 1)
  ])
  if (task.current() === digest) return
  const cache = portraitCache()
  const blob = await cache.read(
    { image: true, digest },
    (request) => render(task, presentation, request),
    signal
  )
  if (!signal.aborted) await task.show(blob, digest)
}

async function drain() {
  if (running) return
  running = true
  try {
    while (tasks.length) {
      await new Promise((resolve) => {
        if (window.requestIdleCallback) window.requestIdleCallback(resolve, { timeout: 1200 })
        else setTimeout(resolve, 100)
      })
      const task = tasks.shift()
      if (!task || task.signal.aborted) continue
      if (document.documentElement.hasAttribute('data-mobile')) {
        const sidebar = document.querySelector('.home-sidebar')
        const flight =
          sidebar?.getAnimations().filter((a) => a.transitionProperty === 'transform') ?? []
        if (flight.length) await Promise.allSettled(flight.map((a) => a.finished))
        if (task.signal.aborted) continue
      }
      // 同一时间至多一个临时实例。模型缺失、离线或缓存配额不足都允许继续使用头像。
      try {
        if (task.capture) await task.capture()
        else await readPortrait(task)
      } catch {
        /* 头像已可用 */
      }
    }
  } finally {
    running = false
  }
}

/** @param {object} task 仅在可见时保留的绘制请求。 @param {boolean} first 优先处理当前角色。 @returns {void} */
export function queuePortrait(task, first = false) {
  if (first) tasks.unshift(task)
  else tasks.push(task)
  void drain()
}

/** @param {object} options 当前模型、访问连接与舞台截图入口。 @param {AbortSignal} signal 卡片离开后取消。 @returns {Promise<Blob>} */
export function outfitPortrait(options, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    function cancel() {
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    // 与侧栏共用一条串行队列，避免滚动列表时并发创建多个 Cubism 实例。
    async function capture() {
      try {
        resolve(await render(options, options.presentation, signal))
      } catch (error) {
        reject(error)
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    queuePortrait({ signal, capture })
  })
}
