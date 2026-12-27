import path from 'node:path'
import { mkdir, stat, rm, rename } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { failure, requireValue } from '../core/support.js'
import { sha256, relativeFile } from './files.js'

const modelsOrigin = 'https://models.dsakiko.org'
const live2dDataset = 'https://www.modelscope.cn/datasets/Jerry4787/dsakiko-live2d/resolve/master/'
const sources = {
  voices:
    'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/character-voices/',
  asr: 'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/asr-whisper-small-q8/',
  gsv: 'https://www.modelscope.cn/models/XXXXRT/GPT-SoVITS-Pretrained/resolve/master/',
  'gsv-turbo': 'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/',
  'gsv-turbo-huggingface': 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/main/',
  'gsv-huggingface': 'https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/main/',
  runtimes:
    'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/runtimes/',
  live2d: live2dDataset,
  backgrounds: live2dDataset + 'backgrounds/',
  'live2d-r2': modelsOrigin + '/'
}

/** @param {string} source 清单中的资源类别。 @param {string} mirror 语音来源偏好。 @returns {string} 本次下载使用的来源。 */
export function voiceDownloadSource(source, mirror) {
  if (source === 'gsv' && mirror === 'huggingface') return 'gsv-huggingface'
  if (source === 'gsv-turbo' && mirror === 'huggingface') return 'gsv-turbo-huggingface'
  return source
}

/** 资源地址只由已编译的来源和相对路径构造，不接受客户端或清单提供任意 URL。 */
export function resourceUrl(source, name) {
  requireValue(Object.hasOwn(sources, source), 'resource_source_denied')
  if (source === 'gsv-turbo' || source === 'gsv-turbo-huggingface')
    requireValue(
      ['gsv-v5-pretrained/s2Gv5turbo.pth', 'gsv-v5-pretrained/vocoder.pth'].includes(name),
      'resource_source_denied'
    )
  return sources[source] + relativeFile(name).split('/').map(encodeURIComponent).join('/')
}

function allowedRedirect(url, source) {
  const value = new URL(url)
  if (value.protocol !== 'https:' || value.username || value.password) return false
  if (source === 'gsv-huggingface' || source === 'gsv-turbo-huggingface')
    return (
      value.hostname === 'huggingface.co' ||
      value.hostname === 'us.aws.cdn.hf.co' ||
      /^cdn-lfs(?:-[a-z0-9-]+)?\.(?:huggingface\.co|hf\.co)$/.test(value.hostname) ||
      value.hostname === 'cas-bridge.xethub.hf.co'
    )
  return (
    [
      'www.modelscope.cn',
      'modelscope.cn',
      'cdn-lfs-cn-1.modelscope.cn',
      'cdn-lfs-cn-2.modelscope.cn'
    ].includes(value.hostname) ||
    /^cdn-lfs-[a-z0-9-]+\.modelscope\.cn$/.test(value.hostname) ||
    /^modelscope-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(value.hostname)
  )
}

/** 手动处理跳转，每跳重新校验来源且不附带任何上传凭据。 */
export async function resourceFetch(
  source,
  name,
  { fetch: transport = fetch, signal, headers = {} } = {}
) {
  let url = resourceUrl(source, name)
  if (source === 'live2d-r2')
    return hostedLive2dFetch(new URL(url).pathname, { transport, signal, headers })
  for (let redirects = 0; redirects < 8; redirects += 1) {
    const response = await transport(url, { signal, headers, redirect: 'manual' })
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    const next = new URL(response.headers.get('location'), url)
    await response.body?.cancel()
    requireValue(
      allowedRedirect(next, source),
      'resource_redirect_denied',
      '资源重定向地址不受支持。'
    )
    url = next.href
  }
  throw failure('resource_redirect_denied', '资源重定向次数过多。')
}

/** @param {string} pathname 固定资源服务的目录或文件路径。 @param {object} options 请求选项。 @returns {Promise<Response>} 原版资源响应。 */
export function hostedLive2dFetch(pathname, { transport = fetch, signal, headers = {} } = {}) {
  const token =
    process.env.DSAKIKO_DOWNLOAD_TOKEN || import.meta.env?.DSAKIKO_BUNDLED_DOWNLOAD_TOKEN
  requireValue(
    token,
    'live2d_token_missing',
    '未配置原版 R2 下载凭据，请改用 ModelScope 或使用完整发行包。'
  )
  requireValue(
    pathname.startsWith('/api/v3/models?') || pathname.startsWith('/ournotes/'),
    'resource_source_denied'
  )
  return transport(modelsOrigin + pathname, {
    signal,
    headers: { ...headers, Authorization: 'Bearer ' + token, 'Accept-Encoding': 'identity' },
    redirect: 'error'
  })
}

/** 固定哈希决定分片身份；完整文件验证成功后才原子交付。 */
export async function downloadFile(
  file,
  directory,
  { fetch: transport = fetch, signal, progress = () => {}, verify } = {}
) {
  await mkdir(directory, { recursive: true })
  const destination = path.join(directory, file.sha256)
  const partial = destination + '.part'
  const checking = verify ? (bytes) => verify(bytes, file.sizeBytes) : undefined
  const exists = async (name) =>
    stat(name).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
  const complete = await exists(destination)
  if (
    complete?.size === file.sizeBytes &&
    (await sha256(destination, signal, checking)) === file.sha256
  )
    return destination
  await rm(destination, { force: true })
  let offset = (await exists(partial))?.size ?? 0
  if (offset > file.sizeBytes) {
    await rm(partial, { force: true })
    offset = 0
  }
  if (offset < file.sizeBytes) {
    const response = await resourceFetch(file.source, file.path, {
      fetch: transport,
      signal,
      headers: offset
        ? { Range: `bytes=${offset}-`, 'Accept-Encoding': 'identity' }
        : { 'Accept-Encoding': 'identity' }
    })
    requireValue(
      response.status === 200 || response.status === 206,
      'resource_download_failed',
      '资源下载失败，请稍后重试。'
    )
    if (response.status === 206)
      requireValue(
        response.headers.get('content-range') ===
          `bytes ${offset}-${file.sizeBytes - 1}/${file.sizeBytes}`,
        'resource_changed',
        '远端资源发生变化，请刷新资源目录后重试。'
      )
    else offset = 0
    let received = offset
    const counter = new Transform({
      transform(chunk, encoding, callback) {
        received += chunk.length
        if (received > file.sizeBytes)
          return callback(failure('resource_changed', '远端文件大小已改变，请刷新资源目录。'))
        progress(received)
        callback(null, chunk)
      }
    })
    await pipeline(
      Readable.fromWeb(response.body),
      counter,
      createWriteStream(partial, { flags: offset ? 'a' : 'w', mode: 0o600 }),
      { signal }
    )
  }
  if (
    (await stat(partial)).size !== file.sizeBytes ||
    (await sha256(partial, signal, checking)) !== file.sha256
  ) {
    await rm(partial, { force: true })
    throw failure('resource_hash_mismatch', '资源校验失败，可能已被更新；请刷新资源目录后重试。')
  }
  await rename(partial, destination)
  return destination
}
