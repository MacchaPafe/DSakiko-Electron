import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { mkdtemp, rm, readFile, copyFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { launchRenderer, root } from './electron.js'

/** 用真实图片和授权地址，单独替换在线图库的上游。 */
async function prepareGallery(backend, page) {
  const bytes = await readFile(join(root, 'resources/icon.png'))
  await backend.assets.using({}, async (owner) => {
    const info = await backend.assets.importAsset(
      { kind: 'bytes', bytes, name: 'local.png', mediaType: 'image/png' },
      owner,
      'chat-image'
    )
    await backend.backgrounds.importImages([info.asset])
  })
  const source = backend.backgrounds.source
  const item = {
    key: 'images/backgrounds/cloud.png',
    name: '在线图片',
    filename: 'cloud.png',
    mirror: 'modelscope',
    previewSha256: 'a'.repeat(64),
    sha256: null
  }
  vi.spyOn(source, 'catalog').mockResolvedValue([item])
  const preview = vi
    .spyOn(source, 'preview')
    .mockResolvedValue('data:image/png;base64,' + bytes.toString('base64'))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = page.getByRole('dialog', { name: '切换舞台背景' })
  const manager = page.getByRole('dialog', { name: '舞台资源' })
  async function decoded(container) {
    const image = container.locator('img[src^="blob:"]').first()
    await image.waitFor()
    await image.evaluate((img) => img.decode())
  }
  return async function openGallery(calls) {
    await button('展开舞台工具').click()
    await button('切换背景').click()
    await decoded(picker)
    await button('管理背景').click()
    await decoded(manager)
    expect(preview).toHaveBeenCalledTimes(calls)
    await button('关闭舞台资源').click()
    await picker.getByRole('button', { name: 'local', exact: true }).click()
    await page
      .locator('.stage-background-layer[data-pending="false"] img[src^="blob:"]')
      .first()
      .waitFor()
    await button('切换背景').click()
    await picker.getByRole('button', { name: /默认背景/ }).click()
    await page
      .locator('.stage-background-layer[data-pending="false"] img[data-builtin-background]')
      .first()
      .waitFor()
  }
}

test.skipIf(!existsSync(join(root, 'resources/builtin-characters/manifest.json')))(
  'WebUI 更换租约后命中模型和背景缓存，清空只影响浏览器文件，关闭后直接回源',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsakiko-web-cache-'))
    let backend, server, application, page
    try {
      backend = await createCoreBackend({
        appDataRoot: join(directory, 'app'),
        resourceLibraryRoot: join(directory, 'library'),
        cacheRoot: join(directory, 'cache'),
        builtinDirectory: join(root, 'resources/builtin-characters'),
        scanReminders: false
      })
      const components = backend.setup.catalog.components.bind(backend.setup.catalog)
      vi.spyOn(backend.setup.catalog, 'components').mockImplementation((options) =>
        components({ ...options, refresh: false })
      )
      server = await startHttpServer(backend, {
        deviceRoot: join(directory, 'device'),
        webRoot: join(root, 'out/web')
      })
      const admin = server.manageDevices
      await admin('configure', {
        enabled: true,
        address: '127.0.0.1',
        single: true,
        confirmed: true,
        alternative: true
      })
      const { invitation } = await admin('invite')
      const origin = new URL(invitation.link).origin
      const html = await fetch(origin)
      expect(html.headers.get('cache-control')).toBe('no-store')
      const entry = (await html.text()).match(/src="(\/assets\/index-[\w-]+\.js)"/)[1]
      const transfer = async (encoding) =>
        fetch(origin + entry, { headers: { 'accept-encoding': encoding } })
      const plain = await transfer('identity')
      const javascript = await plain.text()
      for (const encoding of ['br', 'gzip']) {
        const res = await transfer(encoding)
        expect(res.headers.get('content-encoding')).toBe(encoding)
        expect(res.headers.get('cache-control')).toContain('immutable')
        expect(res.headers.get('vary')).toBe('Accept-Encoding')
        expect(await res.text()).toBe(javascript)
      }
      application = await launchRenderer({ server, directory, rendererUrl: invitation.link })
      page = await application.firstWindow()
      page.setDefaultTimeout(10000)
      const requests = []
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('request', (req) => {
        if (/\/api\/v1\/(assets|previews)\//.test(req.url())) requests.push(req.url())
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      const waiting = page.getByText('请在电脑端确认连接。', { exact: true })
      await waiting.waitFor()
      const hasWasm = existsSync(join(root, 'src/renderer/src/performance/cubism/core.wasm'))
      const core = () => page.evaluate(() => document.documentElement.dataset.cubismCore)
      expect(await core()).toBeUndefined()
      await admin('approve', (await admin('list')).invitation.pending.deviceId)
      const preview = page.locator('[data-character="sakiko"][data-preview-state="ready"]')
      await preview.waitFor()
      expect(await core()).toBe(hasWasm ? 'wasm' : 'js')
      if (hasWasm) {
        const loaded = await page.evaluate(() =>
          performance.getEntriesByType('resource').map((r) => r.name)
        )
        expect(loaded.some((url) => url.endsWith('min.js'))).toBe(false)
        const wasm = loaded.filter((url) => url.endsWith('.wasm'))
        expect(wasm).toHaveLength(1)
        for (const encoding of ['br', 'gzip']) {
          const res = await fetch(wasm[0], { headers: { 'accept-encoding': encoding } })
          expect(res.headers.get('content-type')).toBe('application/wasm')
          expect(res.headers.get('content-encoding')).toBe(encoding)
          expect(res.headers.get('cache-control')).toContain('immutable')
          expect(WebAssembly.validate(await res.arrayBuffer())).toBe(true)
        }
      }
      expect(requests.some((url) => url.endsWith('.moc3'))).toBe(true)
      requests.length = 0
      await page.reload()
      await preview.waitFor()
      expect(requests).toEqual([])
      if (hasWasm) {
        // 初次实例化失败时，复用已经开始加载的纹理，仍能正常切换角色。
        await page.evaluate(() => {
          window.Live2DCubismCore.Moc.fromArrayBuffer = function failCreation() {
            throw new WebAssembly.RuntimeError('模拟创建异常')
          }
        })
        await button('预览爱音').click()
        await page.locator('[data-character="anon"][data-preview-state="ready"]').waitFor()
        expect(await core()).toBe('js')
        expect(await page.evaluate(() => document.documentElement.dataset.cubismFallback)).toBe(
          'create'
        )
        await button('预览祥子').click()
        await preview.waitFor()
      }
      // 每次进场会随机选择动作。固定同一份真实资源，首次加载的其他动作不算缓存回退。
      const options = backend.performance.getLocalStageMotions.bind(backend.performance)
      let entrance
      vi.spyOn(backend.performance, 'getLocalStageMotions').mockImplementation(
        async (presentation) => {
          const motions = await options(presentation)
          entrance ??= {
            asset: presentation.model,
            files: [motions.entrance[0], motions.expression, motions.idleMotion].filter(Boolean)
          }
          return { ...motions, entrance: motions.entrance.slice(0, 1) }
        }
      )
      await button('快速开始').click()
      await button('跳过，直接开始').click()
      const stage = page.locator('.home-canvas[data-stage-state="ready"] canvas').first()
      await stage.waitFor()
      // 初始 loading 也为 false。等首次登场、表情和待机文件真正写入缓存后再划分刷新前后的请求。
      await expect.poll(() => entrance).toBeTruthy()
      const { manifest } = await backend.assets.modelMetadata(entrance.asset)
      await page.waitForFunction(
        async (digests) => {
          const records = await indexedDB.databases()
          const name = records.find((db) => db.name.startsWith('dsakiko-models.'))?.name
          if (!name) return false
          return new Promise((resolve, reject) => {
            const open = indexedDB.open(name)
            open.onerror = () => reject(open.error)
            open.onsuccess = () => {
              const db = open.result
              const check = db.transaction('files').objectStore('files').getAllKeys()
              check.onsuccess = () => resolve(digests.every((key) => check.result.includes(key)))
              check.onerror = () => reject(check.error)
              db.close()
            }
          })
        },
        entrance.files.map((file) => manifest.files[file.member].digest)
      )
      requests.length = 0
      await page.reload()
      await stage.waitFor()
      expect(requests.filter((url) => /\.(moc3|png|json)$/.test(url))).toEqual([])
      if (hasWasm) {
        await expect.poll(core).toBe('wasm')
        await stage.waitFor()
        // 正在播放时触发真实的更新异常，验证现有画布仍在用 JS 驱动新帧。
        await page.evaluate(() => {
          window.Live2DCubismCore.Model.prototype.update = function () {
            throw new WebAssembly.RuntimeError('模拟计算异常')
          }
        })
        await expect.poll(core).toBe('js')
        await page.evaluate(() => {
          const prototype = window.Live2DCubismCore.Model.prototype
          const update = prototype.update
          window.jsFrames = 0
          prototype.update = function () {
            window.jsFrames++
            return update.call(this)
          }
        })
        await expect.poll(() => page.evaluate(() => window.jsFrames)).toBeGreaterThan(3)
        expect(requests.filter((url) => url.endsWith('.moc3'))).toEqual([])
        await page.route('**/*.wasm', (route) => route.abort())
        await page.reload()
        await stage.waitFor()
        await expect.poll(core).toBe('js')
        await page.unroute('**/*.wasm')
        await page.reload()
        await stage.waitFor()
        await expect.poll(core).toBe('wasm')
      }
      const gallery = await prepareGallery(backend, page)
      const originals = () => requests.filter((url) => /\/assets\/[^/]+$/.test(url))
      requests.length = 0
      await gallery(1)
      expect(originals()).toHaveLength(1)
      await page.reload()
      await stage.waitFor()
      requests.length = 0
      await gallery(1)
      expect(originals()).toHaveLength(0)
      await button('设置').click()
      await button('存储空间').click()
      const limit = page.getByLabel('缓存上限', { exact: true })
      expect(await limit.inputValue()).toBe('256000000')
      const used = () => page.getByRole('meter').getAttribute('aria-valuenow').then(Number)
      expect(await used()).toBeGreaterThan(1000000)
      expect(await button('打开文件夹').count()).toBe(0)
      await button('清空缓存').click()
      await button('取消').click()
      expect(await used()).toBeGreaterThan(1000000)
      await limit.selectOption('2000000000')
      await expect.poll(() => limit.inputValue()).toBe('2000000000')
      await button('清空缓存').click()
      await button('确认清空').click()
      await expect.poll(used).toBe(0)
      await limit.selectOption('0')
      await button('关闭并清空').click()
      await page
        .getByText('缓存已关闭。每次加载模型和背景时都会从电脑读取文件。', { exact: true })
        .waitFor()
      requests.length = 0
      await page.reload()
      await stage.waitFor()
      const before = originals().length
      await gallery(2)
      expect(originals().length).toBeGreaterThan(before)
      await button('设置').click()
      await button('存储空间').click()
      expect(await limit.inputValue()).toBe('0')
      await expect.poll(() => requests.some((url) => url.endsWith('.moc3'))).toBe(true)
      expect(errors).toEqual([])
    } catch (error) {
      if (page && !page.isClosed())
        console.error((await page.locator('body').innerText()).slice(0, 320))
      throw error
    } finally {
      await application?.close()
      await server?.close()
      await backend?.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  60000
)

test('IndexedDB 共享容量和清理代次，LRU 按文件淘汰，同一个文件的并发消费者互不取消', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsakiko-idb-'))
  let app
  try {
    await writeFile(
      join(directory, 'index.html'),
      `<script type="module">import {createResourceCache} from './cache.js'; window.createResourceCache=createResourceCache</script>`
    )
    await copyFile(
      join(root, 'src/renderer/src/host/resource-cache.js'),
      join(directory, 'cache.js')
    )
    app = await launchRenderer({
      server: {},
      directory,
      rendererUrl: pathToFileURL(join(directory, 'index.html')).href
    })
    const page = await app.firstWindow()
    const result = await page.evaluate(async () => {
      const { createResourceCache } = window
      const a = createResourceCache('test')
      const b = createResourceCache('test')
      const other = createResourceCache('other')
      const signal = new AbortController().signal
      const hits = []
      function read(cache, key, size = 3) {
        return cache.read(
          { digest: key, size },
          async () => {
            hits.push(key)
            return new ArrayBuffer(size)
          },
          signal
        )
      }
      await a.configure({ limitBytes: 6 })
      await Promise.all([read(a, 'a'), read(b, 'b')])
      await read(b, 'a')
      await read(a, 'c')
      await read(b, 'a')
      await read(b, 'b')
      await read(b, 'oversize', 8)
      const after = await b.overview()
      const isolated = await other.overview()
      const gate = Promise.withResolvers()
      const started = Promise.withResolvers()
      const late = a.read(
        { digest: 'late', size: 2 },
        async () => {
          started.resolve()
          return gate.promise
        },
        signal
      )
      await started.promise
      await b.clear()
      gate.resolve(new ArrayBuffer(2))
      await late
      const cleared = await a.overview()
      const controller = new AbortController()
      const download = Promise.withResolvers()
      let calls = 0
      function load() {
        calls++
        return download.promise
      }
      const file = { digest: 'shared', size: 2 }
      const first = a.read(file, load, controller.signal).catch((error) => error.name)
      const second = a.read(file, load, signal)
      // 等两个查找事务完成，再取消其中一个消费者。
      await a.overview()
      controller.abort()
      download.resolve(new ArrayBuffer(2))
      const aborted = await first
      const length = (await second).byteLength
      await b.configure({ limitBytes: 1 })
      const shrunk = await a.overview()
      await b.configure({ limitBytes: 0 })
      await read(a, 'disabled')
      const disabled = await b.overview()
      let loads = 0
      async function readImage() {
        return a.read(
          { digest: 'background:test', image: true },
          async () => {
            loads++
            return new Blob([new Uint8Array(4)], { type: 'image/png' })
          },
          signal
        )
      }
      await readImage()
      await b.configure({ limitBytes: 6 })
      await read(a, 'model')
      await readImage()
      const image = await readImage()
      const mixed = await b.overview()
      await b.clear()
      await readImage()
      return {
        hits,
        after,
        isolated,
        cleared,
        aborted,
        length,
        calls,
        shrunk,
        disabled,
        mixed,
        loads,
        imageType: image.type
      }
    })
    expect(result.hits).toEqual(['a', 'b', 'c', 'b', 'oversize', 'disabled', 'model'])
    expect(result).toMatchObject({
      loads: 3,
      imageType: 'image/png',
      mixed: { usedBytes: 4, entryCount: 1 }
    })
    expect(result.after).toMatchObject({ entryCount: 2, usedBytes: 6 })
    expect(result.isolated).toMatchObject({ limitBytes: 256000000, usedBytes: 0 })
    expect(result.cleared.usedBytes).toBe(0)
    expect(result).toMatchObject({ aborted: 'AbortError', length: 2, calls: 1 })
    expect(result.shrunk).toMatchObject({ limitBytes: 1, usedBytes: 0, entryCount: 0 })
    expect(result.disabled).toMatchObject({ limitBytes: 0, usedBytes: 0 })
  } finally {
    await app?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
