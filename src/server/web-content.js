import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

// 只协商构建时已生成的格式。普通局域网 HTTP 常常只提供 gzip。
function encodings(header) {
  const weights = new Map()
  for (const part of (header ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';')
    const quality = params.find((value) => /^\s*q\s*=/.test(value))
    const weight = quality ? Number(quality.split('=')[1]) : 1
    weights.set(name.trim(), weight >= 0 && weight <= 1 ? weight : 0)
  }
  function weight(name) {
    return weights.get(name) ?? weights.get('*') ?? 0
  }
  return ['br', 'gzip'].filter((name) => weight(name) > 0).sort((a, b) => weight(b) - weight(a))
}

/**
 * 读取已通过静态白名单的文件，压缩副本缺失时兼容旧构建。
 * @param {string} file 静态文件绝对路径。
 * @param {object} request 请求。
 * @param {boolean} index 是否为页面入口。
 * @returns {Promise<object>} 响应体、缓存头和条件请求结果。
 */
export async function webContent(file, request, index) {
  const headers = {}
  let bytes
  if (/\.(js|css|html|svg|wasm)$/.test(file)) {
    headers.Vary = 'Accept-Encoding'
    for (const encoding of encodings(request.headers['accept-encoding'])) {
      const suffix = encoding === 'br' ? '.br' : '.gz'
      try {
        bytes = await readFile(file + suffix)
        headers['Content-Encoding'] = encoding
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
  bytes ??= await readFile(file)
  if (index) headers['Cache-Control'] = 'no-store'
  else if (/-[\w-]{8}\.[^.]+$/.test(file)) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  } else {
    headers['Cache-Control'] = 'no-cache'
    headers.ETag = '"' + createHash('sha256').update(bytes).digest('base64url') + '"'
    const tags = request.headers['if-none-match']
      ?.split(',')
      .map((tag) => tag.trim().replace(/^W\//, ''))
    if (tags?.includes(headers.ETag) || tags?.includes('*')) return { status: 304, headers }
  }
  headers['Content-Length'] = bytes.length
  return { status: 200, headers, bytes }
}
