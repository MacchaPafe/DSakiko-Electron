import { readLimitedBytes } from '../core/read-limited.js'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { failure, requireValue } from '../core/support.js'
import { resourceFetch } from '../setup/download.js'
import {
  BackgroundPreviewCache,
  backgroundPreviewCacheDirectory,
  previewImageLimit
} from './preview-cache.js'

const origin = 'https://models.dsakiko.org'
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const prefix = 'images/backgrounds/'
const imageLimit = 32 * 1024 * 1024
const sha256Pattern = /^[a-f0-9]{64}$/u

/** @param {Buffer} bytes 图片内容。 @returns {string|null} 支持的图片格式。 */
export function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(png)) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp'
  return null
}

/** @typedef {import('../../shared/contracts/downloads.js').DownloadPreferences['backgrounds']} BackgroundMirror 背景镜像。 */
/** @typedef {{key: string, name: string, filename: string, sha256: string|null, previewSha256?: string, mirror?: BackgroundMirror}} OnlineBackground 背景身份、校验值和下载来源。 */

/** 两套图库共享图片标识，R2 的下载凭据只发往自有资源服务。 */
export class BackgroundSource {
  constructor(
    transport,
    {
      cacheRoot,
      token = process.env.DSAKIKO_DOWNLOAD_TOKEN || import.meta.env?.DSAKIKO_BUNDLED_DOWNLOAD_TOKEN
    } = {}
  ) {
    this.fetch = transport
    this.token = token
    this.previewCache = cacheRoot
      ? new BackgroundPreviewCache(join(cacheRoot, backgroundPreviewCacheDirectory))
      : null
    this.previews = new Map()
    this.previewBytes = 0
    this.previewRequests = new Map()
    this.catalogs = new Map()
  }

  async bytes(mirror, path, limit, signal, progress) {
    if (mirror === 'r2')
      requireValue(this.token, 'background_token_missing', '未配置背景下载凭据，请使用完整发行包。')
    const timeout = AbortSignal.timeout(45000)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const headers = { 'Accept-Encoding': 'identity' }
      const response =
        mirror === 'r2'
          ? await this.fetch(origin + path, {
              headers: {
                ...headers,
                Authorization: 'Bearer ' + this.token,
                'User-Agent': 'D-Sakiko-Downloader/2.0'
              },
              redirect: 'error',
              signal: requestSignal
            })
          : await resourceFetch('backgrounds', path, {
              fetch: this.fetch,
              signal: requestSignal,
              headers
            })
      const errors = {
        401: '下载凭据无效',
        403: '资源服务拒绝访问',
        404: '资源不存在',
        429: '请求过于频繁，请稍后重试'
      }
      if (response.status !== 200) await response.body?.cancel()
      requireValue(
        response.status === 200 && response.body,
        'background_unavailable',
        errors[response.status] ?? '背景资源暂时不可用，请重试。'
      )
      const total = response.headers.get('content-encoding')
        ? 0
        : Number(response.headers.get('content-length')) || 0
      const bytes = await readLimitedBytes(response, {
        limit,
        code: 'background_too_large',
        message: '图片或目录超过大小限制。',
        signal: requestSignal,
        onProgress: (completed) => progress?.({ completed, total })
      })
      const completed = bytes.length
      requireValue(
        completed && (!total || total === completed),
        'background_incomplete',
        '背景资源不完整，请重试。'
      )
      return bytes
    } catch (error) {
      if (error.problem || signal?.aborted) throw error
      throw failure('background_network', '背景资源连接失败或超时，请重试。')
    }
  }

  async load(mirror) {
    const modelscope = mirror === 'modelscope'
    const path = modelscope ? 'catalog.json' : '/api/images?kind=background'
    const bytes = await this.bytes(mirror, path, 4 * 1024 * 1024)
    const invalid = () => failure('background_catalog_invalid', '背景目录格式有误，请刷新重试。')
    let data
    try {
      data = JSON.parse(bytes.toString())
    } catch {
      throw invalid()
    }
    if (
      !Array.isArray(data?.items) ||
      data.items.length > 10000 ||
      (modelscope && data.schemaVersion !== 1)
    )
      throw invalid()
    const seen = new Set()
    return data.items.map((row) => {
      const key = row?.r2_key
      if (
        row?.kind !== 'background' ||
        typeof key !== 'string' ||
        !key.startsWith(prefix) ||
        !key.endsWith('.png') ||
        !key.split('/').every((part) => /^[\w.-]+$/u.test(part) && !part.endsWith('.')) ||
        seen.has(key) ||
        (row.sha256 != null && !sha256Pattern.test(row.sha256)) ||
        (modelscope && (!sha256Pattern.test(row.sha256) || !sha256Pattern.test(row.preview_sha256)))
      )
        throw invalid()
      seen.add(key)
      const filename = key.split('/').at(-1)
      return {
        key,
        filename,
        name: (typeof row.name === 'string' && row.name.trim()) || filename,
        sha256: row.sha256 ?? null,
        ...(modelscope && { previewSha256: row.preview_sha256 }),
        mirror
      }
    })
  }

  async catalog(refresh = false, mirror = 'modelscope') {
    const cached = this.catalogs.get(mirror)
    if (cached && !refresh && Date.now() <= cached.expires) return cached.request
    const request = this.load(mirror)
    this.catalogs.set(mirror, { request, expires: Date.now() + 20 * 60 * 1000 })
    request.catch(() => {
      if (this.catalogs.get(mirror)?.request === request) this.catalogs.delete(mirror)
    })
    return request
  }

  async item(key, mirror) {
    const item = (await this.catalog(false, mirror)).find((entry) => entry.key === key)
    requireValue(item, 'background_missing', '目录中找不到这张背景。')
    return item
  }

  async preview(key, mirror) {
    const item = await this.item(key, mirror)
    const name =
      createHash('sha256')
        .update(JSON.stringify([item.key, item.previewSha256 ?? item.sha256]))
        .digest('hex') + '.png'
    const cached = this.previews.get(name)
    if (cached && cached.expires > Date.now()) return cached.url
    const pending = this.previewRequests.get(name)
    if (pending) return pending
    const request = this.loadPreview(item, name).finally(() => this.previewRequests.delete(name))
    this.previewRequests.set(name, request)
    return request
  }

  async loadPreview(item, name) {
    const generation = this.previewCache?.generation
    let bytes = await this.previewCache?.read(name).catch(() => null)
    const checksumMatches = (content) =>
      !item.previewSha256 ||
      createHash('sha256').update(content).digest('hex') === item.previewSha256
    if (!bytes || imageType(bytes) !== 'image/png' || !checksumMatches(bytes)) {
      const mirror = item.mirror ?? 'r2'
      const suffix = item.key.slice(prefix.length)
      const path = mirror === 'r2' ? '/images/background-previews/' + suffix : 'previews/' + suffix
      bytes = await this.bytes(mirror, path, previewImageLimit)
      requireValue(imageType(bytes) === 'image/png', 'invalid_image', '缩略图格式有误。')
      requireValue(checksumMatches(bytes), 'background_checksum', '背景缩略图校验失败，请重试。')
      // 缓存目录不可写或已满时，本次下载的图片仍可正常显示。
      await this.previewCache?.write(name, bytes, generation).catch(() => {})
    }
    const url = 'data:image/png;base64,' + bytes.toString('base64')
    // 搜索和切页会反复挂载卡片，保留近期已编码的结果以减少磁盘读取和重复编码。
    const previous = this.previews.get(name)
    if (previous) this.previewBytes -= previous.url.length
    this.previews.delete(name)
    this.previews.set(name, { url, expires: Date.now() + 6 * 3600000 })
    this.previewBytes += url.length
    while (this.previewBytes > 12 * 1024 * 1024) {
      const oldest = this.previews.keys().next().value
      this.previewBytes -= this.previews.get(oldest).url.length
      this.previews.delete(oldest)
    }
    return url
  }

  async download(item, signal, progress) {
    const mirror = item.mirror ?? 'r2'
    const path = mirror === 'r2' ? '/' + item.key : 'original/' + item.key.slice(prefix.length)
    const bytes = await this.bytes(mirror, path, imageLimit, signal, progress)
    requireValue(imageType(bytes) === 'image/png', 'invalid_image', '下载的文件不是 PNG 图片。')
    requireValue(
      !item.sha256 || createHash('sha256').update(bytes).digest('hex') === item.sha256,
      'background_checksum',
      '背景图片校验失败，请重试。'
    )
    return bytes
  }
}
