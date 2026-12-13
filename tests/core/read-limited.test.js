import { test, expect, vi } from 'vitest'
import { readLimitedBytes } from '../../src/backend/core/read-limited.js'

test('分块读取按实际字节数限长，允许恰好到达上限和空流', async () => {
  const onProgress = vi.fn()
  const options = { limit: 3, code: 'too_large', onProgress }
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2))
      controller.enqueue(Uint8Array.of(3))
      controller.close()
    }
  })
  const response = new Response(stream, { headers: { 'Content-Length': '1' } })
  expect([...(await readLimitedBytes(response, options))]).toEqual([1, 2, 3])
  expect(onProgress.mock.calls).toEqual([[2], [3]])
  expect(stream.locked).toBe(false)
  expect(await readLimitedBytes(new Response(''), options)).toHaveLength(0)
})
test('超限停止读取并保留调用处的错误语义', async () => {
  const cancel = vi.fn()
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(Uint8Array.of(1, 2))
    },
    cancel
  })
  await expect(
    readLimitedBytes(new Response(stream), { limit: 3, code: 'image_too_large', message: '超限' })
  ).rejects.toMatchObject({ problem: { code: 'image_too_large', message: '超限' } })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(stream.locked).toBe(false)
})
test('读取被阻塞时也能取消，不会把已有片段当作成功结果', async () => {
  const controller = new AbortController()
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }))
  const result = readLimitedBytes(response, {
    limit: 5,
    code: 'too_large',
    signal: controller.signal
  })
  controller.abort()
  await expect(result).rejects.toHaveProperty('name', 'AbortError')
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(response.body.locked).toBe(false)
})
