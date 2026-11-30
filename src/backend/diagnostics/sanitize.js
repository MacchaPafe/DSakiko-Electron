/**
 * 诊断快照脱敏与有界裁剪工具。
 * 规则：
 * 1. 排除鉴权头、Cookie、API Key、credentialScope、临时票据、推理签名或密文。
 * 2. 请求 URL 去除用户信息、查询参数与片段，避免泄露签名 URL。
 * 3. 内联二进制、Base64 内容和上传凭据在入缓冲前丢弃，仅保留类型/大小等安全元数据。
 * 4. 对已知凭据明文值进行遮盖。
 * 5. 超长字段按阈值裁剪并标明省略位置和原因，整份 Step 快照控制在 256 KiB 以内。
 */

import { Buffer } from 'node:buffer'

export const MAX_STEP_SNAPSHOT_BYTES = 256 * 1024
const MAX_STRING_CHARS = 8000
const MAX_ARRAY_ITEMS = 120
const MAX_OBJECT_KEYS = 100
const MAX_DEPTH = 10

const SENSITIVE_KEY_PATTERN =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|secret|token|access[-_]?token|refresh[-_]?token|credential|credentialScope|ticket|signature|redactedData|redacted_data|reasoningEncryptedContent|reasoning_encrypted_content|thoughtSignature|thought_signature|encrypted_content)$/i

const ALLOWED_OUTBOUND_HEADERS = new Set([
  'content-type',
  'accept',
  'user-agent',
  'anthropic-version',
  'anthropic-beta',
  'openai-beta'
])
const ALLOWED_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-length',
  'date',
  'request-id',
  'x-request-id',
  'x-ds-request-id',
  'x-trace-id',
  'retry-after'
])

/**
 * 脱敏 URL，移除用户信息、查询字符串和片段。
 * @param {string} rawUrl 原始请求地址。
 * @returns {string} 脱敏后的地址。
 */
export function sanitizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  try {
    const suffix = ' [已省略查询与凭据参数]'
    // 传输采集和快照入库都会脱敏，保留同一端点的可比较形式。
    const masked = rawUrl.endsWith(suffix)
    const parsed = new URL(masked ? rawUrl.slice(0, -suffix.length) : rawUrl)
    const stripped = masked || parsed.username || parsed.password || parsed.search || parsed.hash
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${stripped ? suffix : ''}`
  } catch {
    return '[无效地址已省略]'
  }
}

/**
 * 过滤并仅保留允许名单内的安全 HTTP 头。
 * @param {Record<string, string> | Headers | [string, string][] | null | undefined} headers 原始 HTTP 头。
 * @param {{ response?: boolean }} [options] 使用响应头允许名单。
 * @returns {Record<string, string>} 安全 HTTP 头对象。
 */
export function sanitizeHeaders(headers, { response = false } = {}) {
  const result = {}
  if (!headers) return result
  const entries = Array.isArray(headers)
    ? headers
    : typeof headers.entries === 'function'
      ? headers.entries()
      : Object.entries(headers)
  for (const [rawKey, rawValue] of entries) {
    const key = String(rawKey).toLowerCase()
    if (!(response ? ALLOWED_RESPONSE_HEADERS : ALLOWED_OUTBOUND_HEADERS).has(key)) continue
    result[key] = typeof rawValue === 'string' ? rawValue.slice(0, 256) : String(rawValue)
  }
  return result
}

/**
 * 判断字符串是否像内联 Data URL 或大段 Base64 数据。
 */
function isInlineBinaryString(text) {
  if (text.startsWith('data:') && text.includes(';base64,')) return true
  if (text.length >= 1024 && /^[A-Za-z0-9+/=\r\n]+$/.test(text.slice(0, 512))) return true
  return false
}

/**
 * 遮盖字符串中已知的凭据值并按上限裁剪。
 * @param {string} value 原始字符串。
 * @param {string[]} secrets 需要遮盖的已知凭据明文集合。
 * @param {number} [maxChars] 最大保留字符数。
 * @returns {string} 脱敏裁剪后的字符串。
 */
export function sanitizeString(value, secrets = [], maxChars = MAX_STRING_CHARS) {
  let text = value
  if (isInlineBinaryString(text)) {
    const bytes = Buffer.byteLength(text, 'utf8')
    return `[已省略内联二进制/Base64 内容，约 ${bytes} 字节]`
  }
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6 && text.includes(secret)) {
      text = text.split(secret).join('[已遮盖凭据]')
    }
  }
  if (/^https?:\/\/\S+[?#]\S+/.test(text.trim()) && text.trim().indexOf(' ') === -1) {
    return sanitizeUrl(text.trim())
  }
  if (text.length > maxChars) {
    const omitted = text.length - maxChars
    return `${text.slice(0, maxChars)}\n…[已裁剪，省略后续 ${omitted} 字符，原因：超过单字段上限]`
  }
  return text
}

/**
 * 递归脱敏并裁剪任意结构，生成可安全存储在诊断缓冲中的 JSON 数据。
 * @param {unknown} value 任意值。
 * @param {{ secrets?: string[], maxChars?: number, maxDepth?: number }} [options] 脱敏选项。
 * @param {number} [depth] 当前递归深度。
 * @returns {unknown} 脱敏后的值。
 */
export function sanitizeValue(value, options = {}, depth = 0) {
  const secrets = options.secrets ?? []
  const maxChars = options.maxChars ?? MAX_STRING_CHARS

  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return sanitizeString(value, secrets, maxChars)
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `[已省略二进制数据，${value.byteLength} 字节]`
  }
  if (depth >= (options.maxDepth ?? MAX_DEPTH)) return '[已省略：超过最大嵌套深度]'

  if (Array.isArray(value)) {
    const sliced = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeValue(item, options, depth + 1))
    if (value.length > MAX_ARRAY_ITEMS) {
      sliced.push(`[已裁剪：省略后续 ${value.length - MAX_ARRAY_ITEMS} 项]`)
    }
    return sliced
  }

  if (typeof value === 'object') {
    // 识别图片/文件内联载荷，仅保留类型和大小元数据。
    if (
      (value.type === 'image' || value.type === 'file') &&
      ('image' in value || 'data' in value)
    ) {
      const payload = value.image ?? value.data
      const size =
        typeof payload === 'string'
          ? Buffer.byteLength(payload, 'utf8')
          : payload instanceof Uint8Array
            ? payload.byteLength
            : null
      return {
        type: value.type,
        mediaType: value.mediaType ?? value.mimeType ?? null,
        omittedPayload: true,
        approxBytes: size,
        reason: '内联附件二进制或编码内容已在采集时丢弃'
      }
    }

    const keys = Object.keys(value)
    const out = {}
    let kept = 0
    for (const key of keys) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[已排除敏感字段]'
        continue
      }
      if (kept >= MAX_OBJECT_KEYS) {
        out.__truncatedKeys = `已省略其余 ${keys.length - kept} 个字段`
        break
      }
      const nextValue = value[key]
      if (key === 'url' && typeof nextValue === 'string') {
        out[key] = sanitizeUrl(nextValue)
      } else {
        out[key] = sanitizeValue(nextValue, options, depth + 1)
      }
      kept += 1
    }
    return out
  }

  return String(value)
}

/**
 * 约束单 Step 完整快照的 UTF-8 字节数不超过 256 KiB；超限时逐步收紧正文上限。
 * @param {{ overview: object, prompt: object, outbound: object }} snapshot 原始快照对象。
 * @param {string[]} [secrets] 需遮盖的已知凭据值。
 * @returns {{ snapshot: { overview: object, prompt: object, outbound: object }, byteSize: number, truncated: boolean }} 裁剪结果与字节数。
 */
export function fitStepSnapshot(snapshot, secrets = []) {
  const limits = [MAX_STRING_CHARS, 2000, 600, 200]
  let sanitized = null
  let byteSize = 0
  let truncated = false

  for (let index = 0; index < limits.length; index += 1) {
    const maxChars = limits[index]
    sanitized = {
      overview: sanitizeValue(snapshot.overview, { secrets, maxChars }),
      prompt: sanitizeValue(snapshot.prompt, { secrets, maxChars }),
      // HTTP 正文嵌在尝试记录下，包装层不应消耗工具 Schema 和原始响应的数据深度。
      outbound: sanitizeValue(snapshot.outbound, { secrets, maxChars, maxDepth: MAX_DEPTH + 6 })
    }
    byteSize = Buffer.byteLength(JSON.stringify(sanitized), 'utf8')
    if (byteSize <= MAX_STEP_SNAPSHOT_BYTES) {
      truncated = index > 0
      return { snapshot: sanitized, byteSize, truncated }
    }
  }

  // 极端情况下仍超过 256 KiB，仅保留概览并标明正文因体积上限省略。
  const fallback = {
    overview: sanitizeValue(snapshot.overview, { secrets, maxChars: 200 }),
    prompt: {
      truncated: true,
      reason: `单步快照超过 ${MAX_STEP_SNAPSHOT_BYTES} 字节上限，Prompt 正文已省略`
    },
    outbound: {
      truncated: true,
      reason: `单步快照超过 ${MAX_STEP_SNAPSHOT_BYTES} 字节上限，请求与响应正文已省略`
    }
  }
  return {
    snapshot: fallback,
    byteSize: Buffer.byteLength(JSON.stringify(fallback), 'utf8'),
    truncated: true
  }
}
