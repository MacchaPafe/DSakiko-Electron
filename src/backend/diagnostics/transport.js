import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { TransformStream } from 'node:stream/web'
import { createParser } from 'eventsource-parser'
import { sanitizeHeaders, sanitizeUrl } from './sanitize.js'

const MAX_RESPONSE_BYTES = 128 * 1024
const SSE_HEAD_BYTES = 96 * 1024
const SSE_HEAD_EVENTS = 112
const SSE_TAIL_EVENTS = 8

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function captureRequest(init) {
  if (typeof init.body !== 'string') return {}
  const body = parseJson(init.body)
  const fields =
    body && typeof body === 'object' && !Array.isArray(body) ? Object.entries(body) : null
  const sequenceField = ['messages', 'input', 'contents'].find((key) => Array.isArray(body?.[key]))
  return {
    requestBody: body ?? '[已省略非 JSON 请求正文]',
    requestBodyBytes: Buffer.byteLength(init.body),
    requestBodySha256: sha256(init.body),
    ...(fields && {
      requestFieldDigests: Object.fromEntries(
        fields
          .filter(([key]) => key !== sequenceField)
          .map(([key, value]) => [key, sha256(JSON.stringify(value))])
      )
    }),
    ...(sequenceField && {
      requestSequenceField: sequenceField,
      requestMessageDigests: body[sequenceField].map((message) => sha256(JSON.stringify(message)))
    })
  }
}

/**
 * 观察 SDK 读取的同一条响应流，避免另起读流导致额外缓冲或等待。
 * @param {Response} response 实际收到的响应。
 * @param {object} capture 单次尝试的正文缓冲与计数。
 * @returns {Response} 正文由同一条响应流驱动，保留原状态和响应头。
 */
function observeResponse(response, capture) {
  const stream = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        capture.bytes += chunk.byteLength
        if (capture.sse) capture.sse.feed(chunk)
        else {
          const remaining = MAX_RESPONSE_BYTES - capture.retained
          if (remaining > 0) {
            const part = Buffer.from(chunk.subarray(0, remaining))
            capture.chunks.push(part)
            capture.retained += part.byteLength
          }
        }
        controller.enqueue(chunk)
      },
      flush() {
        capture.complete = true
      }
    })
  )
  const observed = new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
  for (const key of ['url', 'redirected', 'type'])
    Object.defineProperty(observed, key, { value: response[key] })
  return observed
}

function createStreamCapture() {
  const decoder = new TextDecoder()
  const head = []
  const tail = []
  const tailBudget = MAX_RESPONSE_BYTES - SSE_HEAD_BYTES
  let headBytes = 0
  let tailBytes = 0
  let eventCount = 0
  let stopped = false
  const parser = createParser({
    maxBufferSize: MAX_RESPONSE_BYTES,
    onError(error) {
      if (error.type === 'max-buffer-size-exceeded') stopped = true
    },
    onEvent(event) {
      const size =
        Buffer.byteLength(event.data) +
        Buffer.byteLength(event.id ?? '') +
        Buffer.byteLength(event.event ?? '')
      eventCount++
      if (
        eventCount === head.length + 1 &&
        head.length < SSE_HEAD_EVENTS &&
        headBytes + size <= SSE_HEAD_BYTES
      ) {
        head.push(event)
        headBytes += size
        return
      }
      if (size > tailBudget) return
      while (tail.length >= SSE_TAIL_EVENTS || tailBytes + size > tailBudget)
        tailBytes -= tail.shift().size
      tail.push({ event, size })
      tailBytes += size
    }
  })
  return {
    feed(chunk) {
      if (!stopped) parser.feed(decoder.decode(chunk, { stream: true }))
    },
    finish() {
      if (!stopped) parser.feed(decoder.decode())
      // 用量和结束事件通常位于流尾，保留尾部便于核对真实缓存统计。
      const events = [...head, ...tail.map(({ event }) => event)].map(({ data, id, event }) => {
        const parsed = data === '[DONE]' ? data : parseJson(data)
        return {
          ...(id !== undefined && { id }),
          ...(event !== undefined && { event }),
          data: parsed === undefined ? '[已省略非 JSON 事件正文]' : parsed
        }
      })
      const omittedEvents = eventCount - events.length
      return {
        body: { events, omittedEvents, ...(omittedEvents > 0 && { headEventCount: head.length }) },
        stopped
      }
    }
  }
}

/**
 * 在厂商适配器处理后的 fetch 边界记录一次模型 Step 的所有 HTTP 尝试。
 * @param {typeof fetch} transport 底层网络传输。
 * @param {boolean} captureBody 是否保留可导出的正文。
 * @returns {object} 包装后的 fetch、尝试记录和结束时读取 JSON 用量的入口。
 */
export function createDiagnosticTransport(transport, captureBody) {
  const attempts = []
  const captures = []
  async function observedFetch(url, init = {}) {
    const startedAt = Date.now()
    const record = {
      attemptIndex: attempts.length + 1,
      method: init.method ?? 'POST',
      url: sanitizeUrl(String(url)),
      headers: sanitizeHeaders(init.headers),
      ...(captureBody && captureRequest(init)),
      status: null,
      durationMs: 0,
      error: null
    }
    attempts.push(record)
    try {
      const response = await transport(url, init)
      record.status = response.status
      record.durationMs = Date.now() - startedAt
      if (captureBody)
        record.responseHeaders = sanitizeHeaders(response.headers, { response: true })
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
      const format = contentType.includes('text/event-stream') ? 'sse' : 'json'
      if (!response.body || response.status === 0) return response
      if (!captureBody && !contentType.includes('json')) return response
      const sse = format === 'sse' ? createStreamCapture() : null
      const capture = { record, format, sse, chunks: [], bytes: 0, retained: 0, complete: false }
      captures.push(capture)
      return observeResponse(response, capture)
    } catch (error) {
      record.durationMs = Date.now() - startedAt
      record.error = error?.problem?.code ?? error?.name ?? 'network_error'
      throw error
    }
  }

  function finish() {
    let lastRawBody = null
    for (const capture of captures.splice(0)) {
      const { record, format, sse, chunks, bytes, retained, complete } = capture
      const stream = sse?.finish()
      const parsed =
        !sse && complete && bytes === retained
          ? parseJson(Buffer.concat(chunks, retained).toString('utf8'))
          : undefined
      if (parsed !== undefined) lastRawBody = parsed
      if (!captureBody) continue
      record.responseCapture = {
        format: parsed === undefined && format === 'json' ? 'unavailable' : format,
        bytesRead: bytes,
        complete,
        truncated: stream ? stream.stopped || stream.body.omittedEvents > 0 : bytes > retained
      }
      if (stream) record.responseBody = stream.body
      else if (parsed !== undefined) record.responseBody = parsed
    }
    return lastRawBody
  }

  return { fetch: observedFetch, attempts, finish }
}
