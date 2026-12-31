import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { launchRenderer, root } from './electron.js'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XKZkAAAAASUVORK5CYII=',
  'base64'
)

// 固定首批请求的完成时机，避免把机器性能或外网响应速度当作调度顺序。
async function scrollToEnd(list) {
  await list.evaluate(async (el) => {
    for (let i = 1; i <= 20; i++) {
      el.scrollTop = ((el.scrollHeight - el.clientHeight) * i) / 20
      await new Promise(requestAnimationFrame)
    }
    await new Promise(requestAnimationFrame)
  })
}

test('图库快速滚动只等待首批小图，优先当前屏；服装回滚复用本机副本', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-thumbs-'))
  const backgrounds = Promise.withResolvers()
  const outfits = Promise.withResolvers()
  const images = [],
    clothes = []
  let backend, server, app
  try {
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      cacheRoot: join(directory, 'cache'),
      resourceLibraryRoot: join(directory, 'library'),
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false,
      fetch: async (url) => {
        if (!url.includes('/thumb/costume/')) return new Response(null, { status: 404 })
        clothes.push(url.split('/').at(-1))
        await outfits.promise
        return new Response(png)
      }
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    const items = Array.from({ length: 240 }, (_, i) => ({
      key: 'images/backgrounds/' + i + '.png',
      name: '背景' + i,
      filename: i + '.png',
      sha256: null,
      mirror: 'modelscope'
    }))
    const source = backend.backgrounds.source
    source.catalog = async () => items
    source.bytes = async (_, path) => {
      images.push(Number.parseInt(path.split('/').at(-1), 10))
      await backgrounds.promise
      return png
    }
    backend.outfits.sources.v2 = async (character) =>
      Array.from({ length: 24 }, (_, i) => ({
        id: 'test' + i,
        characterId: character.id,
        source: 'bestdori',
        version: 'v2',
        name: '服装' + i,
        thumbnail: 'assets/jp/thumb/costume/group1_rip/test' + i + '.png'
      }))
    backend.outfits.sources.v3 = async () => []
    server = await startHttpServer(backend, { origins: ['null', 'file://'] })
    app = await launchRenderer({ server, directory, home: true })
    const page = await app.firstWindow()
    page.setDefaultTimeout(8000)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const tab = (name) => page.getByRole('tab', { name, exact: true })
    await btn('展开舞台工具').click()
    await btn('切换背景').click()
    await btn('管理背景').click()
    await tab('在线图库').click()
    const list = page.locator('.background-gallery-scroll:visible')
    await expect.poll(() => images.length).toBe(6)
    await scrollToEnd(list)
    expect(images).toHaveLength(6)
    backgrounds.resolve()
    await list.locator('article').last().locator('img').waitFor()
    expect(images.slice(6).every((i) => i >= 220)).toBe(true)
    expect(images.length).toBeLessThan(26)

    await tab('服装').click()
    await tab('下载').click()
    const panel = page.locator('.outfit-panel-content:visible')
    const cards = panel.locator('.outfit-card')
    await expect.poll(() => clothes.length).toBe(6)
    await scrollToEnd(panel)
    expect(clothes).toHaveLength(6)
    outfits.resolve()
    await cards.last().locator('img').waitFor()
    await panel.evaluate((el) => (el.scrollTop = 0))
    await cards.first().locator('img').waitFor()
    expect(clothes.filter((name) => name === 'test0.png')).toHaveLength(1)
    expect(clothes).toContain('test23.png')
  } finally {
    backgrounds.resolve()
    outfits.resolve()
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 45000)
