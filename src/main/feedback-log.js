import {
  constants,
  appendFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  unlinkSync
} from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const DAY = 86400000

/** 活动文件保持固定名称，归档文件沿用语音缓存管理器可识别的命名。 */
export class RollingLog {
  constructor(
    directory,
    name,
    { volumeBytes = 10 * 1024 ** 2, totalBytes = 100 * 1024 ** 2, now = Date.now } = {}
  ) {
    Object.assign(this, { directory, name, volumeBytes, totalBytes, now })
    this.active = join(directory, name)
    this.initialized = false
  }

  files() {
    let entries
    try {
      entries = readdirSync(this.directory, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name === this.name ||
            (entry.name.startsWith(this.name + '.') &&
              /^\d+-[a-f0-9-]+$/.test(entry.name.slice(this.name.length + 1))))
      )
      .map((entry) => {
        const path = join(this.directory, entry.name)
        const info = lstatSync(path)
        return { path, size: info.size, time: info.mtimeMs }
      })
      .sort((a, b) => a.time - b.time)
  }

  refresh() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const files = this.files()
    this.archives = files.filter((file) => file.path !== this.active)
    const active = files.find((file) => file.path === this.active)
    this.size = active?.size ?? 0
    this.date = active ? new Date(active.time).toDateString() : ''
    this.archivedBytes = this.archives.reduce((sum, file) => sum + file.size, 0)
    this.initialized = true
    if (active && active.time < this.now() - 30 * DAY) {
      unlinkSync(this.active)
      this.size = 0
    }
    this.prune()
  }

  prune(incoming = 0) {
    while (this.archives.length) {
      const first = this.archives[0]
      if (
        first.time >= this.now() - 30 * DAY &&
        this.archivedBytes + this.size + incoming <= this.totalBytes
      )
        break
      try {
        unlinkSync(first.path)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      this.archives.shift()
      this.archivedBytes -= first.size
    }
  }

  rotate() {
    if (!this.initialized) this.refresh()
    if (!this.size) return
    renameSync(this.active, this.active + '.' + this.now() + '-' + randomUUID())
    this.refresh()
  }

  append(record) {
    // 短记录同步追加，使进程异常退出前最后一个已完成的事件仍可在下次反馈。
    const line = JSON.stringify(record) + '\n'
    const bytes = Buffer.byteLength(line)
    const date = new Date(this.now()).toDateString()
    try {
      if (!this.initialized) this.refresh()
      if (this.size && (date !== this.date || this.size + bytes > this.volumeBytes)) this.rotate()
      this.prune(bytes)
      appendFileSync(this.active, line, {
        mode: 0o600,
        flag:
          constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0)
      })
      this.size += bytes
      this.date = date
    } catch (error) {
      this.initialized = false
      // 磁盘故障不能改变原业务的返回值，也不能递归写自己的日志。
      if (!this.lastWarning || this.now() - this.lastWarning > 60000) {
        this.lastWarning = this.now()
        console.warn('无法写入反馈日志', error.code)
      }
    }
  }
}

function safeCode(value) {
  return typeof value === 'string' && /^[a-z][\w.-]{0,80}$/i.test(value) ? value : undefined
}

/** 仅保留调用位置；异常首行和绝对路径可能包含用户数据。 */
function stackFrames(error) {
  const stack = typeof error?.stack === 'string' ? error.stack.slice(0, 16000) : ''
  const frames = []
  for (const line of stack.split('\n').slice(1)) {
    if (!/^\s*at /.test(line)) continue
    const location = line.match(/(?:^|[\\/( ])([\w.-]+\.(?:[cm]?js|jsx|ts|tsx)):(\d+):(\d+)\)?$/)
    if (!location) {
      const internal = line.match(/\b(node:[\w/.-]+:\d+:\d+)\)?$/)
      if (internal) frames.push(internal[1])
      continue
    }
    const fn = line.match(/^\s*at (?:async )?([\w.$<>]+) \(/)?.[1]
    frames.push((fn ? fn + ' ' : '') + location.slice(1).join(':'))
  }
  return frames
}

/** @param {Error} error 捕获的原始错误。 @returns {object} 可写入反馈日志的异常类型、位置和原因链。 */
export function errorDetails(error) {
  const frames = stackFrames(error)
  const causes = []
  const seen = new Set([error])
  let next = error?.cause ?? error?.lastError
  while (next && typeof next === 'object' && !seen.has(next) && causes.length < 5) {
    seen.add(next)
    causes.push({
      type: safeCode(next.name) ?? 'Error',
      code: safeCode(next.code),
      frames: stackFrames(next)
    })
    next = next.cause ?? next.lastError
  }
  const cause = error?.lastError ?? error
  const status = cause?.statusCode ?? cause?.status
  const headers = cause?.responseHeaders
  const requestId =
    headers?.['x-request-id'] ?? headers?.['request-id'] ?? headers?.['x-ds-request-id']
  // 提取可诊断的固定原因，而不是写入可能包含提示词、请求体或路径的异常首行。
  const reasons = [
    'fetch failed',
    'Failed to fetch',
    'Cannot read properties of undefined',
    'Cannot read properties of null',
    'Unexpected end of JSON input',
    'Maximum call stack size exceeded',
    'Permission denied',
    'No space left on device',
    'Connection refused'
  ]
  const reason = reasons.find(
    (value) =>
      typeof error?.message === 'string' &&
      error.message.toLowerCase().includes(value.toLowerCase())
  )
  return {
    type: safeCode(error?.name) ?? 'Error',
    code: safeCode(error?.problem?.code ?? error?.code),
    systemCode: safeCode(error?.cause?.code),
    status: Number.isInteger(status) ? status : undefined,
    requestId:
      typeof requestId === 'string' && /^(?:req[-_])?[a-f0-9-]{16,64}$/i.test(requestId)
        ? requestId
        : undefined,
    reason,
    causes: causes.length ? causes : undefined,
    frames
  }
}

const causeLabels = new Map(
  Object.entries({
    ENOSPC: '磁盘空间不足。',
    EACCES: '没有访问所需文件的权限。',
    EPERM: '系统拒绝了这项操作。',
    ENOENT: '所需文件不存在。',
    ECONNREFUSED: '连接被拒绝。',
    ETIMEDOUT: '连接超时。',
    timeout: '请求超时。',
    authentication: '服务端鉴权失败。',
    rate_limit: '服务端请求过于频繁。',
    quota_exhausted: '服务配额已用尽。',
    model_stream_failed: '模型响应在传输期间中断。'
  })
)

function reportable(error) {
  const code = error?.problem?.code
  if (!code) return true
  return (
    error.problem.retryable ||
    /(?:internal_error|_failed|_unavailable|_timeout|_network|_hash_mismatch|^timeout$|^authentication$|^quota_exhausted$)/.test(
      code
    )
  )
}

/** 汇合各进程事件，按故障指纹合并短时重复，向窗口发送可用于反馈的编号。 */
export class FeedbackLog {
  constructor(general, speech, notify = () => {}, now = Date.now) {
    Object.assign(this, { general, speech, notify, now })
    this.seen = new WeakMap()
    this.groups = new Map()
    this.notices = new Map()
    this.pendingIds = new Map()
  }

  write(record) {
    this.general.append({ time: new Date(this.now()).toISOString(), ...record })
  }

  fault(error, { source, operation, operationId, origin, notify = false, durationMs, level }) {
    const known = error && typeof error === 'object' && this.seen.get(error)
    if (known) {
      if (notify && known.publishedCount !== known.count) this.publish(known)
      return known.id
    }
    const details = errorDetails(error)
    const visible = reportable(error)
    const key = JSON.stringify([
      source,
      operation,
      level,
      details.type,
      details.code,
      details.systemCode,
      details.status,
      details.reason,
      details.frames,
      details.causes
    ])
    let group = this.groups.get(key)
    if (!group || this.now() - group.started >= 10000) {
      if (group) this.finish(group)
      const hex = randomBytes(4).toString('hex').toUpperCase()
      group = {
        id: visible
          ? (this.pendingIds.get(key) ?? hex.slice(0, 4) + '-' + hex.slice(4))
          : undefined,
        key,
        summary:
          causeLabels.get(details.code) ??
          causeLabels.get(details.systemCode) ??
          (details.status ? '服务端返回 HTTP ' + details.status + '。' : undefined),
        count: 1,
        started: this.now(),
        level: level ?? (visible ? 'ERROR' : 'WARN'),
        source,
        operation,
        operationId,
        visible
      }
      this.groups.set(key, group)
      this.write({
        level: group.level,
        source,
        operation,
        operationId,
        origin,
        event: 'failed',
        errorId: group.id,
        durationMs,
        ...details
      })
      if (this.groups.size > 256) {
        const [oldKey, oldest] = this.groups.entries().next().value
        this.finish(oldest)
        this.groups.delete(oldKey)
      }
    } else {
      group.count++
      group.lastTime = this.now()
    }
    if (error && typeof error === 'object') this.seen.set(error, group)
    if (notify) this.publish(group)
    return group.id
  }

  publish(group) {
    if (!group.visible) return
    const previous = this.notices.get(group.id)
    const count = (previous?.count ?? 0) + group.count - (group.publishedCount ?? 0)
    group.publishedCount = group.count
    this.pendingIds.set(group.key, group.id)
    this.notices.set(group.id, {
      id: group.id,
      operation: group.operation,
      count,
      summary: group.summary
    })
    this.notify()
  }

  dismiss(id) {
    this.notices.delete(id)
    for (const [key, pendingId] of this.pendingIds) {
      if (pendingId === id) this.pendingIds.delete(key)
    }
    this.notify()
  }

  finish(group) {
    if (group.count <= (group.writtenCount ?? 1)) return
    this.write({
      time: new Date(group.lastTime).toISOString(),
      level: group.level,
      source: group.source,
      operation: group.operation,
      operationId: group.operationId,
      errorId: group.id,
      event: 'repeated',
      count: group.count
    })
    group.writtenCount = group.count
  }

  flush(all = false) {
    for (const [key, group] of this.groups) {
      if (all || this.now() - group.started >= 10000) {
        this.finish(group)
        if (this.now() - group.started >= 10000) this.groups.delete(key)
      }
    }
  }
}
