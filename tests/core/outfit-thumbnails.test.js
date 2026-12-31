import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { BackgroundPreviewCache } from '../../src/backend/backgrounds/preview-cache.js'
import { OutfitSources, outfitThumbnailKey } from '../../src/backend/live2d-import/sources.js'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XKZkAAAAASUVORK5CYII=',
  'base64'
)
const item = {
  source: 'bestdori',
  version: 'v2',
  id: '036_test',
  name: '制服',
  characterId: 'tomori',
  thumbnail: 'assets/jp/thumb/costume/group1_rip/036_test.png'
}

test('在线服装合并读取，重启后复用磁盘。版本、来源和角色变化隔离，过期或损坏时重新下载', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outfit-thumbs-'))
  try {
    const fetch = vi.fn(async () => new Response(png))
    const start = () => new OutfitSources(fetch, new BackgroundPreviewCache(dir))
    const source = start()
    await Promise.all([source.preview(item), source.preview(item)])
    const restored = start()
    expect(await restored.preview(item)).toEqual({ bytes: png, type: 'png' })
    expect(fetch).toHaveBeenCalledTimes(1)
    const file = join(dir, outfitThumbnailKey(item) + '.thumb')
    await writeFile(file, 'bad')
    await restored.preview(item)
    expect(fetch).toHaveBeenCalledTimes(2)
    await utimes(file, 0, 0)
    await restored.preview(item)
    expect(fetch).toHaveBeenCalledTimes(3)
    for (const change of [
      { characterId: 'anon' },
      { thumbnail: 'other.png' },
      { mirror: 'modelscope', source: 'modelscope', version: 'v3', sha256: 'f'.repeat(64) }
    ]) {
      await restored.preview({ ...item, ...change })
    }
    expect(fetch).toHaveBeenCalledTimes(6)
    expect(await readdir(dir)).toHaveLength(4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('临时失败和非图片不会污染服装预览，清理操作阻止未完成的小图写回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outfit-thumbs-'))
  try {
    const cache = new BackgroundPreviewCache(dir)
    const started = Promise.withResolvers()
    const request = Promise.withResolvers()
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(new Response('html'))
      .mockImplementationOnce(() => {
        started.resolve()
        return request.promise
      })
    const source = new OutfitSources(fetch, cache)
    await expect(source.preview(item)).rejects.toThrow('offline')
    expect(await source.preview(item)).toBeNull()
    const pending = source.preview(item)
    await started.promise
    await cache.withFiles(true, async (names) => expect(names).toEqual([]))
    request.resolve(new Response(png))
    expect(await pending).toMatchObject({ type: 'png' })
    expect(await readdir(dir)).toHaveLength(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('同一 V3 模型的 R2 与 ModelScope 目录共用封面缓存，缩略图始终从 ModelScope 读取', async () => {
  const hosted = {
    characterId: 'tomori',
    id: 'model_1',
    name: '服装',
    sha256: 'b'.repeat(64),
    sizeBytes: 45,
    thumbnail: 'covers/tomori/model_1.webp',
    path: 'models/tomori/model_1.zip'
  }
  const transport = vi.fn(async (address) =>
    String(address).endsWith('catalog.json')
      ? Response.json({ schemaVersion: 1, items: [hosted] })
      : new Response(png)
  )
  const source = new OutfitSources(transport)
  const [model] = await source.v3({ id: 'tomori' })
  const mirror = { ...model, mirror: 'r2', path: 'ournotes/tomori/model_1/r3.zip' }
  expect(model.thumbnail).toBe('covers/tomori/model_1.webp')
  expect(outfitThumbnailKey(model)).toBe(outfitThumbnailKey(mirror))
  expect(await source.preview(mirror)).toMatchObject({ type: 'png' })
  expect(String(transport.mock.lastCall[0])).toMatch(
    /modelscope\.cn.*covers\/tomori\/model_1.webp$/
  )
})
