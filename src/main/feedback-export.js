import { closeSync, createReadStream, openSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { Zip, ZipDeflate, strToU8 } from 'fflate'
import { DAY } from './feedback-log.js'
import { speechExportText } from './processes/speech-log.js'

/** 两种导出方式共用时间范围，原始模式保留语音进程写入的完整文本。 */
function exportLine(kind, line, start, end, rawSpeech) {
  let record
  try {
    record = JSON.parse(line)
  } catch {
    return null
  }
  const time = Date.parse(record?.time)
  if (!Number.isFinite(time) || time < start || time > end) return null
  if (kind === 'application') return record
  const stamp = new Date(time).toISOString()
  if (record.stream === 'host') {
    if (!['started', 'ready', 'exited'].includes(record.event)) return null
    return {
      time: stamp,
      stream: 'host',
      event: record.event,
      exitCode: Number.isInteger(record.exitCode) ? record.exitCode : undefined,
      signal: /^SIG[A-Z]{1,10}$/.test(record.signal) ? record.signal : undefined
    }
  }
  if (!['stdout', 'stderr'].includes(record.stream)) return null
  return { time: stamp, stream: record.stream, text: rawSpeech ? record.text : speechExportText(record.text) }
}

/**
 * 在时间窗内逐行筛选通用和语音记录，流式生成 ZIP。临时文件与目标在同一目录，
 * 导出中断时保留已有反馈包。源文件的初始长度界定本次读取，活动日志可继续追加。
 */
export async function exportFeedback(
  target,
  log,
  { end, days = 1, version, errorId, rawSpeech = true, platform = process.platform, arch = process.arch }
) {
  if (![1, 7, 30].includes(days)) throw new Error('无效的日志范围')
  log.flush(true)
  const start = end - days * DAY
  const manifest = {
    version,
    platform,
    systemVersion: release(),
    arch,
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    errorId,
    applicationRecords: 0,
    rawSpeech,
    speechRecords: 0
  }
  const temporary = join(dirname(target), '.dsakiko-feedback-' + randomUUID() + '.tmp')
  const output = await open(temporary, 'wx', 0o600)
  let chunks = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    chunks.push(bytes)
  })
  async function drain() {
    if (chunks.length) await output.writeFile(Buffer.concat(chunks))
    chunks = []
  }
  try {
    for (const [kind, store] of [
      ['application', log.general],
      ['speech', log.speech]
    ]) {
      const entry = new ZipDeflate(kind + '.jsonl', { level: 3 })
      let batch = ''
      let added = false
      // 单独固定活动文件，避免轮转后误读新文件；历史分卷依次打开，限制文件句柄数。
      const files = store.files().filter((file) => file.size > 0 && file.time >= start)
      const activeFd = files.some((file) => file.path === store.active)
        ? openSync(store.active, 'r')
        : null
      try {
        for (const { path, size } of files) {
          const options = path === store.active ? { fd: activeFd, autoClose: false } : {}
          const stream = createReadStream(path, { ...options, end: size - 1 })
          const reader = createInterface({ input: stream, crlfDelay: Infinity })
          try {
            for await (const line of reader) {
              const record = exportLine(kind, line, start, end, rawSpeech)
              if (!record) continue
              if (!added) {
                zip.add(entry)
                added = true
              }
              manifest[kind + 'Records']++
              batch += JSON.stringify(record) + '\n'
              if (batch.length >= 65536) {
                entry.push(strToU8(batch))
                await drain()
                batch = ''
              }
            }
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          } finally {
            reader.close()
            if (path !== store.active) stream.destroy()
          }
        }
      } finally {
        if (activeFd !== null) closeSync(activeFd)
      }
      if (added) {
        entry.push(strToU8(batch), true)
        await drain()
      }
    }
    const metadata = new ZipDeflate('manifest.json')
    zip.add(metadata)
    metadata.push(strToU8(JSON.stringify(manifest, null, 2)), true)
    zip.end()
    await drain()
    await output.close()
    await rename(temporary, target)
  } finally {
    await output.close()
    await rm(temporary, { force: true })
  }
}
