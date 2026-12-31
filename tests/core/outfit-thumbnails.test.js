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
