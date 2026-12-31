import { useEffect, useRef, useState } from 'react'
import { optionalPlatform } from '../../host/platform.js'
import { watchThumbnail } from './thumbnail-queue.js'

/** @typedef {{url: string,release?:()=>void, invalidate?:()=>void}} ThumbnailImage 临时 URL 或带访问租约的本机图片。 */

/** @param {Blob} blob 已读取的小图。 @param {object} cache 当前设备的资源缓存。 @param {string} digest 缓存键。 @returns {ThumbnailImage} */
export function cachedImage(blob, cache, digest) {
  const url = URL.createObjectURL(blob)
  return {
    url,
    release: () => URL.revokeObjectURL(url),
    invalidate: () => void cache.remove(digest).catch(() => {})
  }
}

/** @param {string} url 服务端返回的小图。 @returns {Blob} 可写入缓存的图片。 */
export function thumbnailBlob(url) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(url)
  if (!match) throw Error('缩略图格式有误。')
  const encoded = url.slice(match[0].length)
  const bytes = Uint8Array.fromBase64
    ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  return new Blob([bytes], { type: match[1] })
}

/**
 * @param {string|null} digest 缺少可靠版本标识的旧目录只使用服务端缓存。
 * @param {()=>Promise<string|null>} request 服务端已经校验过的在线预览。
 * @returns {Promise<ThumbnailImage|null>} 仅在支持设备分区缓存的客户端保存一份小图。
 */
export async function onlineThumbnail(digest, request) {
  const cache = optionalPlatform()?.resourceCache
  if (!cache || !digest) {
    const url = await request()
    return url ? { url } : null
  }
  async function download() {
    const url = await request()
    return thumbnailBlob(url)
  }
  // 在线小图请求一旦发出就允许写完缓存，滚出视野只解除节点对结果的引用。
  const blob = await cache.read({ image: true, digest }, download, new AbortController().signal)
  return cachedImage(blob, cache, digest)
}

/**
 * @param {((changed: (url:string|null)=>void, signal:AbortSignal)=>Promise<ThumbnailImage|null>) | null} load 卡片当前资源的稳定读取函数。
 * @returns {object} 占位节点、可用地址和图片解码失败处理。
 */
export function useGalleryThumbnail(load) {
  const ref = useRef(null)
  const [url, setUrl] = useState(null)
  const current = useRef(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (!load) return
    return watchThumbnail(ref.current, async (signal) => {
      function changed(next) {
        if (!signal.aborted) {
          setMissing(!next)
          setUrl(next)
        }
      }
      signal.addEventListener(
        'abort',
        () => {
          current.current?.release?.()
          current.current = null
          setMissing(false)
          setUrl(null)
        },
        { once: true }
      )
      try {
        const result = await load(changed, signal)
        if (signal.aborted) return result?.release?.()
        current.current = result
        changed(result?.url ?? null)
      } catch {
        // 单张图失败保留占位，离开后再次进入可重试。
        changed(null)
      }
    })
  }, [load])
  function failed() {
    current.current?.invalidate?.()
    setMissing(true)
    setUrl(null)
  }
  return { ref, url, failed, missing }
}
