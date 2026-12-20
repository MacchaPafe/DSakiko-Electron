import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CharacterAvatar } from './CharacterAvatar.jsx'
import { platformHost } from '../../host/platform.js'
import { createResourceCache } from '../../host/resource-cache.js'
import { stageModelKey } from '../../performance/stage-layout.js'
import { portraitVersion } from '../../performance/portrait-expression.js'

const tasks = []
let running = false
let desktopCache

// 浏览器沿用按后端隔离的缓存及其容量限制。桌面肖像单独限制在 12 MiB，不缓存完整模型。
function portraitCache() {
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
        await readPortrait(task)
      } catch {
        /* 头像已可用 */
      }
    }
  } finally {
    running = false
  }
}

// Radix 切换页签会卸载列表。只短暂保留最近可见的压缩图，地址随组件释放。
const recent = new WeakMap()
function framesFor(client) {
  if (!recent.has(client)) recent.set(client, new Map())
  return recent.get(client)
}

/** @param {object} props 角色摘要、资源连接和离屏绘制入口。 @returns {import('react').ReactElement} 默认模型的静态肖像。 */
export function RolePortrait({ role, client, renderPortrait, retry }) {
  const container = useRef(null)
  const [photo, setPhoto] = useState(null)
  const current = useRef(null)
  const id = role.id
  useLayoutEffect(() => {
    const saved = framesFor(client).get(id)
    if (saved?.version === portraitVersion) {
      current.current = { digest: saved.digest, url: URL.createObjectURL(saved.blob) }
      setPhoto(current.current)
    }
    return () => {
      if (current.current) URL.revokeObjectURL(current.current.url)
      current.current = null
      setPhoto(null)
    }
  }, [client, id])

  const clear = useCallback(() => {
    framesFor(client).delete(id)
    if (current.current) URL.revokeObjectURL(current.current.url)
    current.current = null
    setPhoto(null)
  }, [client, id])

  useEffect(() => {
    let controller
    async function show(blob, digest, signal) {
      const url = URL.createObjectURL(blob)
      try {
        const next = new Image()
        next.src = url
        await next.decode()
        signal.throwIfAborted()
        const frames = framesFor(client)
        frames.delete(id)
        frames.set(id, { blob, digest, version: portraitVersion })
        if (frames.size > 24) frames.delete(frames.keys().next().value)
        if (current.current) URL.revokeObjectURL(current.current.url)
        current.current = { url, digest }
        setPhoto(current.current)
      } catch {
        URL.revokeObjectURL(url)
        if (!signal.aborted) await portraitCache().remove(digest)
      }
    }
    // 隐藏的抽屉在视口外。以导航滚动区为根，空闲时提前准备首屏，避免首次展开才建立 WebGL 实例。
    const mobile = document.documentElement.hasAttribute('data-mobile')
    const root = mobile ? container.current.closest('.home-navigation') : null
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          controller?.abort()
          controller = null
          return
        }
        if (controller) return
        controller = new AbortController()
        const { signal } = controller
        const task = {
          renderPortrait,
          client,
          role,
          signal,
          current: () => current.current?.digest,
          clear,
          show: (blob, digest) => show(blob, digest, signal)
        }
        if (entry.target.closest('[aria-current]')) tasks.unshift(task)
        else tasks.push(task)
        void drain()
      },
      { root, rootMargin: root ? '64px 0px' : '0px' }
    )
    observer.observe(container.current)
    return () => {
      observer.disconnect()
      controller?.abort()
    }
  }, [role, id, client, renderPortrait, retry, clear])
  function fallback() {
    if (current.current !== photo) return
    void portraitCache()
      .remove(photo.digest)
      .catch(() => {})
    clear()
  }
  return (
    <span className="role-portrait" aria-hidden="true" ref={container}>
      {photo ? (
        <img className="role-frame" alt="" src={photo.url} onError={fallback} />
      ) : (
        <CharacterAvatar role={role} client={client} size={40} />
      )}
    </span>
  )
}
