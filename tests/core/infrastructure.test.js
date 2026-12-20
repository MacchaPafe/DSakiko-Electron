import { mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { SerialQueue, readJson, writeJson, safeId } from '../../src/backend/core/files.js'
import { Speech } from '../../src/backend/speech/interface.js'
import { PythonSpeechTransport } from '../../src/backend/speech/python-transport.js'

const directories = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

test('串行操作失败不吞掉调用方错误，也不阻塞后续修改或其他身份', async () => {
  const queue = new SerialQueue()
  const order = []
  let release
  const first = queue.run('chat', async () => {
    await new Promise((resolve) => {
      release = resolve
    })
    order.push('first')
    throw new Error('保存失败')
  })
  const rejected = expect(first).rejects.toThrow('保存失败')
  const second = queue.run('chat', () => order.push('second'))
  await queue.run('other-chat', () => order.push('other'))
  expect(order).toEqual(['other'])
  release()
  await rejected
  await second
  expect(order).toEqual(['other', 'first', 'second'])
})

test('JSON 发布失败保留旧文件并清理临时文件，损坏 JSON 不能当作缺省值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsakiko-files-'))
  directories.push(directory)
  const file = join(directory, 'settings.json')
  expect(await readJson(file, { revision: 0 })).toEqual({ revision: 0 })
  await writeJson(file, { revision: 1 })
  const cyclic = {}
  cyclic.self = cyclic
  await expect(writeJson(file, cyclic)).rejects.toThrow()
  expect(await readJson(file)).toEqual({ revision: 1 })
  expect(await readdir(directory)).toEqual(['settings.json'])
  await writeFile(file, '{invalid-json')
  await expect(readJson(file, { revision: 0 })).rejects.toBeInstanceOf(SyntaxError)
})

test.runIf(process.platform === 'win32')(
  'Windows 同一 JSON 的读写排队，外部句柄持续占用时保留旧文件',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsakiko-files-'))
    directories.push(directory)
    const file = join(directory, 'state.json')
    const [, first, , second] = await Promise.all([
      writeJson(file, { revision: 1 }),
      readJson(file),
      writeJson(file, { revision: 2 }),
      readJson(file)
    ])
    expect(first).toEqual({ revision: 1 })
    expect(second).toEqual({ revision: 2 })

    const handle = await open(file, 'r')
    try {
      await expect(writeJson(file, { revision: 3 })).rejects.toMatchObject({ syscall: 'rename' })
      expect(await readJson(file)).toEqual({ revision: 2 })
      expect(await readdir(directory)).toEqual(['state.json'])
    } finally {
      await handle.close()
    }
    await writeJson(file, { revision: 3 })
    expect(await readJson(file)).toEqual({ revision: 3 })
  }
)

function speechFixture(fetcher) {
  const assets = {
    inspect: vi.fn(async () => ({})),
    createTemporaryOwner: vi.fn(async (kind) => kind + ':test'),
    releaseWhenPossible: vi.fn(async () => {}),
    reportMaintenance: vi.fn(),
    bindOwnerProcess: vi.fn(async () => {}),
    localPath: (asset) => '/managed/' + asset.id,
    importAsset: vi.fn(async () => ({ asset: { id: 'audio' } }))
  }
  const connection = { url: 'http://127.0.0.1:12345', token: 'test-token', runId: 'runA' }
  vi.stubGlobal('fetch', fetcher)
  const speech = new Speech({ connect: async () => connection, assets })
  return { speech, assets, connection }
}

test('驻留设置不启动语音服务，预加载按不同权重计数并随轮次撤回', async () => {
  const requests = []
  const { speech } = speechFixture(async (url, options) => {
    requests.push([new URL(url).pathname, JSON.parse(options.body)])
    return new Response(null, { status: 204 })
  })
  const connect = vi.spyOn(speech, 'connect')
  const roles = ['a', 'b'].map((id) => ({ gptWeights: { id }, sovitsWeights: { id: 'shared' } }))
  const turn = new AbortController()
  await speech.setResidentLimit(1)
  await speech.preload('turn', roles, turn.signal)
  await speech.setResidentLimit(2)
  expect(connect).not.toHaveBeenCalled()
  await speech.preload('turn', [roles[0], ...roles], turn.signal)
  expect(requests.at(-1)).toEqual([
    '/speech/preload',
    {
      owner: 'turn',
      models: [
        { gpt: '/managed/a', sovits: '/managed/shared' },
        { gpt: '/managed/b', sovits: '/managed/shared' }
      ]
    }
  ])
  turn.abort()
  expect(requests.at(-1)).toEqual(['/speech/preload', { owner: 'turn', models: [] }])
  await speech.setResidentLimit(1)
  expect(requests.at(-1)).toEqual(['/speech/resident-limit', { limit: 1 }])
})

test('预热握手期间切精度，在下一次模型预加载时重启一次', async () => {
  const { speech, connection } = speechFixture(async () => new Response(null, { status: 204 }))
  const handshake = Promise.withResolvers()
  const connect = vi.spyOn(speech, 'connect').mockReturnValueOnce(handshake.promise)
  speech.restart = vi.fn(async () => null)
  const warming = speech.warmup()
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
  const changed = speech.markRuntimeChanged()
  handshake.resolve(connection)
  await Promise.all([warming, changed])
  expect(speech.restart).not.toHaveBeenCalled()
  const role = { gptWeights: { id: 'g' }, sovitsWeights: { id: 's' } }
  await speech.preload('turn', [role], new AbortController().signal)
  expect(speech.restart).toHaveBeenCalledOnce()
  expect(speech.runtimeWaiting).toBe(false)
})

test('引擎切换失败后保留提示，重试握手成功才通知生效', async () => {
  const { speech, connection } = speechFixture(async () => new Response(null, { status: 204 }))
  speech.restart = vi.fn(async () => null)
  await speech.warmup()
  const states = []
  const stop = speech.observeRuntime(({ waiting }) => states.push(waiting))
  await speech.markRuntimeChanged()
  await speech.markRuntimeChanged()
  const role = { gptWeights: { id: 'g' }, sovitsWeights: { id: 's' } }
  const preload = () => speech.preload('turn', [role], new AbortController().signal)
  vi.spyOn(speech, 'connect')
    .mockRejectedValueOnce(new Error('启动失败'))
    .mockResolvedValue({ ...connection, runId: 'runB' })
  await expect(preload()).rejects.toThrow('启动失败')
  expect(states).toEqual([false, true])
  await preload()
  expect(speech.restart).toHaveBeenCalledOnce()
  expect(states).toEqual([false, true, false])
  stop()
  await speech.markRuntimeChanged()
  expect(states).toEqual([false, true, false])
})

test.each([
  ['Japanese', 'えっ、1st LIVEのこと？', 'えっ、ファーストライブのこと？'],
  ['ja', '2ndLive、3rdライブ、10th LIVE', 'セカンドライブ、サードライブ、テンスライブ'],
  ['all_ja', '次のLIVEは？1st live！', '次のライブは？ファーストライブ！'],
  ['Japanese', 'MyGO!!!!!の公式YouTubeで', 'マイゴの公式ユーチューブで'],
  [
    'Japanese',
    'I live here. 21st LIVE、livehouse、MyGoods、YouTuber',
    'I live here. 21st LIVE、livehouse、MyGoods、YouTuber'
  ],
  [
    'Japanese',
    '1st LIVE、21st LIVE',
    '初ライブ、21st LIVE',
    [{ text: '1st LIVE', reading: '初ライブ' }]
  ],
  ['Chinese', 'MyGO!!!!!的1st LIVE', 'MyGO!!!!!的1st LIVE']
])('合成时按语言处理演出名 %s %s', async (language, text, expected, pronunciationOverrides) => {
  const requests = []
  const { speech } = speechFixture(async (_, options) => {
    requests.push(JSON.parse(options.body))
    return new Response(JSON.stringify({ task_id: 'runA-task' }))
  })
  await speech.submit({
    text,
    language,
    pronunciationOverrides,
    priority: 1,
    voice: {
      gptWeights: { id: 'gpt' },
      sovitsWeights: { id: 'sovits' },
      referenceAudio: { id: 'reference' },
      referenceText: '1st LIVE',
      referenceLanguage: 'Japanese'
    }
  })
  expect(requests[0].text).toBe(expected)
  expect(requests[0].voice.reference_text).toBe('1st LIVE')
})

test('正式 Speech 接口转换请求，并发查询同一任务只导入一次成功音频', async () => {
  const requests = []
  const { speech, assets } = speechFixture(async (url, options) => {
    requests.push({ url, options })
    const value =
      options.method === 'POST'
        ? { task_id: 'runA-task' }
        : { status: 'succeeded', audio_path: '/temporary/result.wav', duration_ms: 1250 }
    return new Response(JSON.stringify(value))
  })
  const id = await speech.submit({
    text: '【走近（放慢）】「祥子」你好',
    language: 'Chinese',
    priority: 1,
    speed: 1.2,
    v5Speed: 0.95,
    sentencePauseMs: 400,
    pronunciationOverrides: [{ text: '祥子', reading: '小祥' }],
    voice: {
      gptWeights: { id: 'gpt' },
      sovitsWeights: { id: 'sovits' },
      referenceAudio: { id: 'reference' },
      referenceText: '参考',
      referenceLanguage: 'Japanese'
    },
    sampling: { topK: 15, topP: 0.9, temperature: 0.7, seed: 42, sampleSteps: 32 }
  })
  expect(id).toBe('runA-task')
  expect(JSON.parse(requests[0].options.body)).toMatchObject({
    text: '小祥你好',
    language: 'zh',
    speed: 1.2,
    v5_speed: 0.95,
    sentence_pause_ms: 400,
    voice: { gpt_weights_path: '/managed/gpt', reference_language: 'ja' },
    sampling: { top_k: 15, top_p: 0.9, temperature: 0.7, seed: 42, sample_steps: 32 }
  })
  expect(requests[0].options.headers.Authorization).toBe('Bearer test-token')
  const results = await Promise.all([speech.getTask(id), speech.getTask(id)])
  expect(results[0]).toEqual(results[1])
  expect(results[0].audio).toEqual({ asset: { id: 'audio' }, durationMs: 1250 })
  expect(assets.importAsset).toHaveBeenCalledExactlyOnceWith(
    { kind: 'local-file', path: '/temporary/result.wav' },
    'speech:test',
    'audio'
  )
})

test('取消一个 Speech 等待不取消共享轮询，Python 重启后旧任务不重新提交', async () => {
  vi.useFakeTimers()
  let reads = 0
  const fetcher = vi.fn(
    async () =>
      new Response(JSON.stringify(++reads === 1 ? { status: 'running' } : { status: 'cancelled' }))
  )
  const { speech, connection } = speechFixture(fetcher)
  const controller = new AbortController()
  const first = speech.waitForResult('runA-task', controller.signal)
  const second = speech.waitForResult('runA-task')
  const cancelled = expect(first).rejects.toHaveProperty('name', 'AbortError')
  controller.abort()
  await cancelled
  await vi.advanceTimersByTimeAsync(400)
  expect(await second).toMatchObject({ status: 'cancelled' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  connection.runId = 'runB'
  await expect(speech.getTask('runA-task')).rejects.toHaveProperty(
    'problem.code',
    'task_unavailable'
  )
  expect(fetcher).toHaveBeenCalledTimes(2)
})

test('Python 提交通信失败只发送一次，无法确认结果时不自动重试副作用', async () => {
  const fetcher = vi.fn(async () => {
    throw new TypeError('连接中断')
  })
  vi.stubGlobal('fetch', fetcher)
  const transport = new PythonSpeechTransport(
    async () => ({ url: 'http://127.0.0.1:12345', token: 'test-token', runId: 'runA' }),
    { localPath: async () => '/managed/voice', importAudio: vi.fn() }
  )
  await expect(
    transport.submit({ text: '你好', language: 'zh', priority: 1, voice: {} })
  ).rejects.toHaveProperty('problem.code', 'speech_unavailable')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('safeId 校验遵循白名单规范，放行有效字符并拒绝越界与不安全文件名', () => {
  // 合法 ID：支持 ASCII 字母数字、中日文等各语言 Unicode 字符、下划线与连字符
  expect(safeId('alpha-123_456')).toBe('alpha-123_456')
  expect(safeId('角色_01')).toBe('角色_01')
  expect(safeId('キャラ-1')).toBe('キャラ-1')
  expect(safeId('a'.repeat(100))).toBe('a'.repeat(100))

  // 非法 ID：空字符串、超长字符、非字符串类型
  expect(() => safeId('')).toThrow()
  expect(() => safeId('a'.repeat(101))).toThrow()
  expect(() => safeId(null)).toThrow()
  expect(() => safeId(12345)).toThrow()

  // 非法 ID：路径穿越、文件系统保留字符、控制字符与空白
  expect(() => safeId('..')).toThrow()
  expect(() => safeId('../test')).toThrow()
  expect(() => safeId('test/item')).toThrow()
  expect(() => safeId('test\\item')).toThrow()
  expect(() => safeId('test.json')).toThrow()
  expect(() => safeId('test id')).toThrow()
  expect(() => safeId('test:name')).toThrow()
  expect(() => safeId('test\0null')).toThrow()
})

test('输入保护绑定进程后若 Python 重启，提交不会发送到新进程', async () => {
  const fetcher = vi.fn()
  const { speech, assets, connection } = speechFixture(fetcher)
  assets.createTemporaryOwner.mockImplementation(async (kind) => {
    if (kind === 'speech') connection.runId = 'runB'
    return kind + ':test'
  })
  await expect(
    speech.submit({
      priority: 1,
      text: 'hello',
      language: 'Chinese',
      voice: {
        gptWeights: { id: 'gpt' },
        sovitsWeights: { id: 'sovits' },
        referenceAudio: { id: 'reference' }
      }
    })
  ).rejects.toHaveProperty('problem.code', 'task_unavailable')
  expect(fetcher).not.toHaveBeenCalled()
})
