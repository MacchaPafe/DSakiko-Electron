import { afterEach, expect, test, vi } from 'vitest'
import { createAudioOutput } from '../../src/renderer/src/performance/audio-output.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

const outputs = []
afterEach(() => {
  for (const output of outputs.splice(0)) output.close()
  vi.useRealTimers()
})

class FakeAudio extends EventTarget {
  static instances = []
  constructor(url) {
    super()
    this.src = url
    FakeAudio.instances.push(this)
  }
  async play() {}
  pause() {}
}

function fixture(access, onSpeechAudio) {
  FakeAudio.instances = []
  const client = {
    assets: {
      access: vi.fn(access ?? (async () => ({ url: 'audio', leaseId: 'lease' }))),
      releaseAccess: vi.fn(async () => {})
    }
  }
  const output = createAudioOutput(client, { Audio: FakeAudio, onSpeechAudio })
  outputs.push(output)
  return { client, output }
}

const guide = { audio: { asset: { id: 'audio' }, durationMs: 100 } }

test('音频真正结束或停止时释放访问租约，循环 BGM 保留到停止', async () => {
  const { output, client } = fixture()
  await output.play(guide, {})
  expect(client.assets.releaseAccess).not.toHaveBeenCalled()
  FakeAudio.instances[0].dispatchEvent(new Event('ended'))
  expect(client.assets.releaseAccess).toHaveBeenCalledExactlyOnceWith('lease')
  await output.setBgm({ enabled: true, loop: true, audio: { id: 'bgm' } }, {})
  expect(client.assets.releaseAccess).toHaveBeenCalledTimes(1)
  output.close()
  expect(client.assets.releaseAccess).toHaveBeenCalledTimes(2)
})

test.each([
  [0.7, 0],
  [0, 0.7]
])('等待资源时从 %s 切换至 %s，使用最新音量', async (before, after) => {
  const access = Promise.withResolvers()
  const { output } = fixture(() => access.promise)
  const pending = output.play(guide, { volume: before })
  output.setVolume({ volume: after })
  access.resolve({ url: 'audio', leaseId: 'lease' })
  await pending
  expect(FakeAudio.instances[0].volume).toBe(after)
  output.setVolume({ volume: before })
  expect(FakeAudio.instances[0].volume).toBe(before)
})

test('实时语音只调整分析后的增益，切回历史试听时改用媒体音量', async () => {
  const gain = { value: 1 }
  const { output } = fixture(undefined, (audio) => (audio ? gain : undefined))
  await output.play(guide, { volume: 0.7 })
  expect(gain.value).toBe(0.7)
  output.setVolume({ volume: 0 })
  expect(gain.value).toBe(0)
  expect(FakeAudio.instances[0].volume).toBeUndefined()
  const request = new AbortController()
  await output.playPreview(guide.audio, { volume: 0.5, signal: request.signal, onStop: vi.fn() })
  expect(FakeAudio.instances[1].volume).toBe(0.5)
  output.setVolume({ volume: 0.3 })
  expect(FakeAudio.instances[1].volume).toBe(0.3)
  expect(gain.value).toBe(0)
})

test('停止发生在访问请求返回之前，迟到租约立即释放且不播放', async () => {
  let resolveAccess
  const { output, client } = fixture(
    () =>
      new Promise((resolve) => {
        resolveAccess = resolve
      })
  )
  const pending = output.play(guide, {})
  output.stop()
  resolveAccess({ url: 'late', leaseId: 'late-lease' })
  await pending
  expect(FakeAudio.instances).toHaveLength(0)
  expect(client.assets.releaseAccess).toHaveBeenCalledWith('late-lease')
})

test('音频资源返回时已经进入动作收尾，则释放租约且不启动语音', async () => {
  let resolveAccess
  let elapsed = 50
  const { output, client } = fixture(
    () =>
      new Promise((resolve) => {
        resolveAccess = resolve
      })
  )
  const pending = output.play(guide, { offsetMs: elapsed, getOffsetMs: () => elapsed })
  elapsed = 100
  resolveAccess({ url: 'late', leaseId: 'late-lease' })
  await pending
  expect(FakeAudio.instances).toHaveLength(0)
  expect(client.assets.releaseAccess).toHaveBeenCalledExactlyOnceWith('late-lease')
})

test('历史语音共用实时音轨，停止时通知按钮且不驱动舞台口型', async () => {
  const onSpeechAudio = vi.fn()
  const { output, client } = fixture(undefined, onSpeechAudio)
  const request = new AbortController()
  const onStop = vi.fn()
  await output.playPreview(guide.audio, { volume: 0.5, signal: request.signal, onStop })
  const preview = FakeAudio.instances[0]
  expect(preview.volume).toBe(0.5)
  expect(onSpeechAudio).not.toHaveBeenCalledWith(preview)
  await output.play(guide, {})
  expect(preview.src).toBe('')
  expect(onStop).toHaveBeenCalledTimes(1)
  expect(client.assets.releaseAccess).toHaveBeenCalledExactlyOnceWith('lease')
  const live = FakeAudio.instances[1]
  expect(onSpeechAudio).toHaveBeenLastCalledWith(live)
  request.abort()
  expect(live.src).toBe('audio')
})

test('关闭记录时取消待加载的历史语音，读取失败时反馈给对应按钮', async () => {
  let resolveAccess
  const { output, client } = fixture(
    () =>
      new Promise((resolve) => {
        resolveAccess = resolve
      })
  )
  const request = new AbortController()
  const onStop = vi.fn()
  const pending = output.playPreview(guide.audio, { volume: 1, signal: request.signal, onStop })
  request.abort()
  resolveAccess({ url: 'late', leaseId: 'late-lease' })
  await pending
  expect(FakeAudio.instances).toHaveLength(0)
  expect(onStop).toHaveBeenCalledTimes(1)
  expect(client.assets.releaseAccess).toHaveBeenCalledWith('late-lease')

  const error = Error('音频文件缺失')
  client.assets.access.mockRejectedValueOnce(error)
  await output.playPreview(guide.audio, { volume: 1, signal: new AbortController().signal, onStop })
  expect(onStop).toHaveBeenLastCalledWith(error)
})

test('正式客户端续期活动访问与草稿，关闭后释放且停止续期', async () => {
  vi.useFakeTimers()
  const methods = []
  const client = createBackendClient({
    baseUrl: 'http://localhost',
    token: 'test',
    fetch: async (url) => {
      if (url.endsWith('/command-session')) return Response.json({ value: { sessionId: 'test' } })
      const method = url.split('/').at(-1)
      methods.push(method)
      if (method === 'renewLeases' || method === 'releaseLeases')
        return Response.json({ value: [{ value: null }, { value: null }] })
      const value = method === 'access' ? { url: 'audio', leaseId: 'lease' } : { draftId: 'draft' }
      return new Response(JSON.stringify({ value }))
    }
  })
  await client.assets.access({ id: 'audio' })
  await client.assets.createDraft()
  await vi.advanceTimersByTimeAsync(60000)
  expect(methods).toEqual(['access', 'createDraft', 'renewLeases'])
  client.close()
  await vi.advanceTimersByTimeAsync(0)
  expect(methods.at(-1)).toBe('releaseLeases')
  const count = methods.length
  await vi.advanceTimersByTimeAsync(120000)
  expect(methods).toHaveLength(count)
})

test('客户端关闭后才返回的访问凭证也会释放', async () => {
  let resolveAccess
  const methods = []
  const client = createBackendClient({
    baseUrl: 'http://localhost',
    token: 'test',
    fetch: async (url) => {
      if (url.endsWith('/command-session')) return Response.json({ value: { sessionId: 'test' } })
      const method = url.split('/').at(-1)
      methods.push(method)
      if (method === 'access')
        return new Promise((resolve) => {
          resolveAccess = resolve
        })
      return new Response(JSON.stringify({ value: null }))
    }
  })
  const pending = client.assets.access({ id: 'audio' })
  await Promise.resolve()
  client.close()
  resolveAccess(new Response(JSON.stringify({ value: { url: 'late', leaseId: 'late-lease' } })))
  await expect(pending).rejects.toHaveProperty('code', 'client_closed')
  expect(methods).toEqual(['access', 'releaseAccess'])
})

test('过期后按新票据更新 URL，草稿引用被回收时报告失败，不重发文件', async () => {
  vi.useFakeTimers()
  const calls = []
  const client = createBackendClient({
    baseUrl: 'http://localhost',
    token: 'test',
    fetch: async (url, options) => {
      if (url.endsWith('/command-session')) return Response.json({ value: { sessionId: 'test' } })
      const method = url.split('/').at(-1)
      const args = JSON.parse(options.body).args
      calls.push({ method, args })
      if (method === 'renewLeases')
        return Response.json({
          value: args[0].map((lease) => ({
            problem: { code: lease.kind === 'draft' ? 'lease_expired' : 'asset_access_expired' }
          }))
        })
      if (method === 'access') {
        const id = calls.filter((c) => c.method === method).length
        return Response.json({ value: { leaseId: 'id' + id, url: 'audio' + id } })
      }
      if (method === 'createDraft' && args[0].length)
        return Response.json({ problem: { code: 'asset_missing', retryable: false } })
      if (method === 'upload') return Response.json({ value: { asset: { id: 'file' } } })
      return Response.json({ value: { draftId: 'draft' } })
    }
  })
  outputs.push(client)
  const observer = vi.fn(),
    lost = vi.fn(),
    changed = vi.fn()
  const dispose = client.assets.observeLeaseProblems(observer)
  const access = await client.assets.access({ id: 'audio' }, changed)
  const { draftId } = await client.assets.createDraft([], lost)
  await client.assets.upload({ draftId, base64: 'YQ==' })
  await Promise.all([client.assets.renewResources(), client.assets.renewResources()])
  expect(lost).toHaveBeenCalledOnce()
  expect(observer.mock.lastCall[0]).toMatchObject([
    { kind: 'draft', id: draftId, problem: { code: 'asset_missing' } }
  ])
  expect(changed).toHaveBeenCalledWith({ leaseId: access.leaseId, url: 'audio2' })
  expect(calls.findLast((c) => c.method === 'createDraft').args).toEqual([[{ id: 'file' }]])
  await client.assets.releaseAccess(access.leaseId)
  expect(calls.at(-1)).toEqual({ method: 'releaseAccess', args: ['id2'] })
  await vi.advanceTimersByTimeAsync(60000)
  expect(calls.filter((c) => c.method === 'renewLeases')).toHaveLength(1)
  expect(calls.filter((c) => c.method === 'upload')).toHaveLength(1)
  dispose()
})

test('续期与释放交错，迟到的新票据必须释放且不能更新界面', async () => {
  const calls = []
  const started = Promise.withResolvers(),
    late = Promise.withResolvers()
  const changed = vi.fn()
  const client = createBackendClient({
    baseUrl: 'http://localhost',
    token: 'test',
    fetch: async (url, options) => {
      const method = url.split('/').at(-1)
      calls.push([method, JSON.parse(options.body).args])
      if (method === 'access' && calls.length > 1) {
        started.resolve()
        return late.promise
      }
      if (method === 'renewLeases')
        return Response.json({ value: [{ problem: { code: 'asset_access_expired' } }] })
      return Response.json({ value: { leaseId: 'old', url: 'old' } })
    }
  })
  outputs.push(client)
  await client.assets.access({ id: 'asset' }, changed)
  const renewing = client.assets.renewResources()
  await started.promise
  await client.assets.releaseAccess('old')
  late.resolve(Response.json({ value: { leaseId: 'new', url: 'new' } }))
  await renewing
  expect(changed).not.toHaveBeenCalled()
  expect(calls.at(-1)).toEqual(['releaseAccess', ['new']])
  expect(await client.assets.renewResources()).toEqual([])
})
