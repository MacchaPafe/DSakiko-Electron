import { mkdir, mkdtemp, appendFile, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { startHttpServer } from '../../src/server/http-server.js'
import { DAY, errorDetails, FeedbackLog, RollingLog } from '../../src/main/feedback-log.js'
import { exportFeedback } from '../../src/main/feedback-export.js'
import { SpeechProcess } from '../../src/main/processes/speech-process.js'
import { testPython } from '../helpers/platform.js'
import { loggedOperation, setOperationLog } from '../../src/backend/core/operation-log.js'
import { failure, problem } from '../../src/backend/core/support.js'

let directory
let general
let speech
let log
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsakiko-feedback-'))
  general = new RollingLog(directory, 'application.log')
  speech = new RollingLog(directory, 'speech.log')
  log = new FeedbackLog(general, speech)
})
afterEach(async () => {
  setOperationLog(null)
  await rm(directory, { recursive: true, force: true })
})

test('CP936 环境下，Python 语音进程启动失败前的两路中文输出原样落盘', async () => {
  const packageDir = join(directory, 'speech')
  await mkdir(packageDir)
  await writeFile(join(packageDir, '__init__.py'), '')
  await writeFile(
    join(packageDir, 'server.py'),
    'import sys\nprint("正在加载语音模型")\nsys.exit("语音模型加载失败")\n'
  )
  const host = new SpeechProcess(
    directory,
    directory,
    async () => ({
      pythonExecutable: testPython,
      runtimeEnvironment: { PYTHONIOENCODING: 'cp936' },
      assetsRoot: directory,
      gptSovits: { resources: {} },
      maxConcurrent: 1,
      maxResident: 1
    }),
    speech
  )
  try {
    await expect(host.connect()).rejects.toHaveProperty('problem.code', 'speech_unavailable')
  } finally {
    await host.close()
  }
  const readRecords = async () =>
    (await readFile(speech.active, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  await expect
    .poll(readRecords)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stream: 'stdout', text: '正在加载语音模型' }),
        expect.objectContaining({ stream: 'stderr', text: '语音模型加载失败' })
      ])
    )
})

test('未知异常在后端与反馈卡中共用编号，重复故障计数且不落盘自由文本', async () => {
  setOperationLog(log)
  const errorAtSameLine = () =>
    Object.assign(new Error('secret-chat-content'), {
      stack: 'Error: secret-chat-content\n    at save (/Users/private-user/app/support.js:14:2)',
      code: 'ENOSPC'
    })
  let id
  for (let i = 0; i < 2; i++) {
    const error = errorAtSameLine()
    await expect(
      loggedOperation(
        'backend',
        'settings.save',
        () => {
          throw error
        },
        { notify: false }
      )
    ).rejects.toBe(error)
    id = problem(error, { notify: true }).errorId
  }
  log.flush(true)
  expect([...log.notices.values()]).toEqual([
    { id, operation: 'settings.save', count: 2, summary: '磁盘空间不足。' }
  ])
  const text = await readFile(general.active, 'utf8')
  expect(text).not.toMatch(/secret-chat-content|private-user/)
  expect(text).toContain('save support.js:14:2')
  const records = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(records.filter((r) => r.event === 'failed')).toHaveLength(1)
  expect(records[0].operationId).toBe(records[1].operationId)
  expect(records.at(-1)).toMatchObject({ event: 'repeated', errorId: id, count: 2 })
  const expected = Object.assign(new Error(), {
    problem: { code: 'invalid_input', retryable: false }
  })
  expect(problem(expected, { notify: true }).errorId).toBeUndefined()
  expect(log.notices.size).toBe(1)
})

test('保留深层调用和原始异常的内部帧，循环原因链只写一次', () => {
  const cause = new TypeError('private-message')
  cause.stack =
    'TypeError: private-message\n    at process.task (node:internal/process/task_queues:1:2)'
  cause.cause = cause
  const error = new Error('request failed', { cause })
  error.stack +=
    '\n' +
    Array.from({ length: 20 }, (_, i) => '    at next (/private/worker.js:' + (i + 1) + ':2)').join(
      '\n'
    )
  const details = errorDetails(error)
  expect(details.frames).toContain('next worker.js:20:2')
  expect(details.causes).toEqual([
    { type: 'TypeError', frames: ['node:internal/process/task_queues:1:2'] }
  ])
  expect(JSON.stringify(details)).not.toContain('private-message')
})

test('未知业务异常通过真实 HTTP 返回相同编号，重放原请求只产生一次故障', async () => {
  setOperationLog(log)
  const server = await startHttpServer({
    settings: {
      async saveConnection() {
        throw new Error('PRIVATE_BACKEND_ERROR')
      }
    }
  })
  try {
    const session = await fetch(server.baseUrl + '/api/v1/command-session', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + server.token }
    }).then((response) => response.json())
    const request = () =>
      fetch(server.baseUrl + '/api/v1/call/settings/saveConnection', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          args: [{ id: 'example', key: 'PRIVATE_API_KEY' }],
          requestId: 'same-command',
          commandSession: session.value.sessionId,
          sequence: 1
        })
      }).then((response) => response.json())
    const first = await request()
    expect(first.problem).toMatchObject({
      code: 'internal_error',
      errorId: expect.stringMatching(/^[A-F0-9]{4}-[A-F0-9]{4}$/)
    })
    expect(await request()).toEqual(first)
    expect(log.notices.get(first.problem.errorId)).toMatchObject({
      count: 1,
      operation: 'settings.saveConnection'
    })
    const text = await readFile(general.active, 'utf8')
    expect(text).toContain(first.problem.errorId)
    expect(text).not.toMatch(/PRIVATE_BACKEND_ERROR|PRIVATE_API_KEY/)
  } finally {
    await server.close()
  }
})

test('在线背景缩略图请求失败时返回问题并记录警告，不发布反馈卡', async () => {
  setOperationLog(log)
  const server = await startHttpServer({
    backgrounds: {
      async preview() {
        throw failure('background_network', '背景资源连接失败或超时，请重试。')
      }
    }
  })
  try {
    const response = await fetch(server.baseUrl + '/api/v1/call/backgrounds/preview', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ args: ['images/backgrounds/classroom.png'] })
    })
    expect(response.status).toBe(400)
    const payload = await response.json()
    expect(payload.problem.code).toBe('background_network')
    expect(log.notices.size).toBe(0)
    const records = (await readFile(general.active, 'utf8')).trim().split('\n')
    expect(records.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        level: 'WARN',
        event: 'failed',
        operation: 'backgrounds.preview',
        code: 'background_network'
      })
    ])
  } finally {
    await server.close()
  }
})

test('按大小与日期轮转，只清理过期或超额的日志分卷', async () => {
  const now = Date.now()
  const stale = join(directory, 'application.log.123-a')
  await writeFile(stale, 'old')
  await utimes(stale, new Date(now - DAY * 31), new Date(now - DAY * 31))
  const unrelated = join(directory, 'other.log')
  await writeFile(unrelated, 'keep')
  const store = new RollingLog(directory, 'application.log', { volumeBytes: 80, totalBytes: 160 })
  for (let i = 0; i < 12; i++) store.append({ i, text: 'x'.repeat(38) })
  expect(store.files().reduce((sum, file) => sum + file.size, 0)).toBeLessThanOrEqual(160)
  expect(store.files().length).toBeGreaterThan(1)
  expect(store.files().some((file) => file.path === stale)).toBe(false)
  expect(await readFile(unrelated, 'utf8')).toBe('keep')
  await utimes(store.active, new Date(now - DAY), new Date(now - DAY))
  store.refresh()
  store.append({ event: 'newDay' })
  expect(JSON.parse(await readFile(store.active, 'utf8'))).toEqual({ event: 'newDay' })
})

test('ZIP 对两类日志共用精确的 24 小时边界，跨分卷过滤和脱敏', async () => {
  const end = Date.now()
  const times = [end - DAY - 1, end - DAY, end - 10000, end, end + 1]
  for (const [i, t] of times.entries()) {
    const time = new Date(t).toISOString()
    general.append({ time, event: 'sample', i })
    speech.append({
      time,
      stream: 'stderr',
      text:
        i === 2 ? 'secret-chat-content' : 'File "/Users/private-user/worker.py", line 123, in run'
    })
    if (i === 2) {
      general.rotate()
      speech.rotate()
    }
  }
  await appendFile(speech.active, 'legacy-undated-secret\n')
  const file = join(directory, 'feedback.zip')
  await exportFeedback(file, log, { end, version: '0.1.0', errorId: 'ABCD-1234' })
  const files = unzipSync(await readFile(file))
  expect(JSON.parse(strFromU8(files['manifest.json']))).toMatchObject({
    from: new Date(end - DAY).toISOString(),
    to: new Date(end).toISOString(),
    errorId: 'ABCD-1234',
    rawSpeech: true,
    applicationRecords: 3,
    speechRecords: 3
  })
  const records = strFromU8(files['application.jsonl'])
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  expect(records.map((r) => r.i).sort()).toEqual([1, 2, 3])
  const raw = strFromU8(files['speech.jsonl'])
  expect(raw).toContain('private-user')
  expect(raw).toContain('secret-chat-content')
  expect(raw).not.toContain('legacy-undated-secret')

  await exportFeedback(file, log, { end, version: '0.1.0', rawSpeech: false })
  const filtered = strFromU8(unzipSync(await readFile(file))['speech.jsonl'])
  expect(filtered).not.toMatch(/private-user|secret-chat-content|legacy-undated-secret/)
  expect(filtered).toContain('worker.py')
})
