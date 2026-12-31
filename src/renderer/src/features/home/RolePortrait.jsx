import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CharacterAvatar } from './CharacterAvatar.jsx'
import { portraitVersion } from '../../performance/portrait-expression.js'
import { portraitCache, queuePortrait } from './portrait-queue.js'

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
        queuePortrait(task, Boolean(entry.target.closest('[aria-current]')))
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
