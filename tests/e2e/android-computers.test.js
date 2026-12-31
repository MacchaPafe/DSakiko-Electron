import { build } from 'vite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { launchRenderer, root } from './electron.js'

// 只提供本机副本，不访问手机、局域网或真实电脑。
function offlineBridge() {
  const pc = {
    serverId: 'test',
    name: '书房',
    lastConnectedAt: new Date().setHours(9, 42, 0, 0),
    fingerprint: 'abc123',
    origin: 'https://127.0.0.1:18421'
  }
  sessionStorage.setItem('android-offline', JSON.stringify([pc.serverId, pc.fingerprint]))
  const computers = [pc]
  if (sessionStorage.getItem('test-duplicate'))
    computers.push({
      ...pc,
      serverId: 'old',
      fingerprint: 'def456',
      origin: 'https://192.168.0.2:18421',
      lastConnectedAt: undefined
    })
  window.Sakiko = {
    postMessage(text) {
      const { op, id } = JSON.parse(text)
      const replies = {
        init: { computers, version: '159' },
        computers: { computers, permitted: false },
        stageOpen: {
          base: '',
          files: { ['a'.repeat(64)]: 35700000 },
          state: JSON.parse(sessionStorage.getItem('test-stage') ?? '{}')
        },
        historyRead: JSON.parse(sessionStorage.getItem('test-history') ?? '{}'),
        routeStatus: {
          network: '蜂窝 + VPN',
          connected: false,
          duration: 4300,
          discovery: '暂停',
          rows: [{ address: '192.168.0.2:18421', priority: '兜底', state: '等待重试', delay: 1500 }]
        },
        stageUsage: 0,
        appVersion: { updates: true, version: '0.2.0-beta.1', code: 5 }
      }
      queueMicrotask(() =>
        window.Sakiko.onmessage({ data: JSON.stringify({ id, value: replies[op] ?? true }) })
      )
    }
  }
}

async function withAndroid(bridge, run) {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-sheet-'))
  const bundle = join(directory, 'android')
  let app
  try {
    await build({
      configFile: join(root, 'vite.android.config.js'),
      logLevel: 'silent',
      build: { outDir: bundle }
    })
    app = await launchRenderer({ directory, server: {}, rendererUrl: 'about:blank' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(3500)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'https://android.test') return route.abort()
      return route.fulfill({
        path: join(bundle, url.pathname === '/' ? 'index.html' : url.pathname)
      })
    })
    await page.addInitScript(bridge)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      mobile: true,
      deviceScaleFactor: 1
    })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('https://android.test/')
    await run(page, cdp)
    expect(errors).toEqual([])
  } finally {
    await app?.close()
    await rm(directory, { recursive: true, force: true })
  }
}

test('Android 切换电脑面板按点击位置收起，返回与退出过渡保持一致', async () => {
  await withAndroid(offlineBridge, async (page, cdp) => {
    const transitions = await page.evaluateHandle(() => {
      const completed = []
      document.addEventListener('transitionend', (event) => {
        if (!event.target.matches('dialog.computer-menu')) return
        const direction = event.target.hasAttribute('data-visible') ? 'open' : 'close'
        completed.push([direction, event.pseudoElement, event.propertyName])
      })
      return completed
    })
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await btn('展开侧栏').click()
    const sheet = page.locator('dialog.computer-menu')
    async function open() {
      await btn('切换电脑').click()
      await sheet.waitFor()
      await sheet.evaluate((node) =>
        Promise.allSettled(node.getAnimations().map((a) => a.finished))
      )
    }
    async function tap(x, y) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await open()
    const bounds = await sheet.boundingBox()
    expect(bounds.y).toBeGreaterThan(10)
    await tap(12, bounds.y + 40)
    expect(await sheet.isVisible()).toBe(true)
    await page.mouse.move(120, bounds.y + 40)
    await page.mouse.down()
    await page.mouse.move(120, 20)
    await page.mouse.up()
    expect(await sheet.isVisible()).toBe(true)
    await tap(180, 20)
    await sheet.waitFor({ state: 'detached' })
    for (const direction of ['open', 'close']) {
      expect(await transitions.jsonValue()).toContainEqual([direction, '', 'transform'])
      expect(await transitions.jsonValue()).toContainEqual([direction, '::backdrop', 'opacity'])
    }
    expect(await btn('切换电脑').isVisible()).toBe(true)
    await open()
    await btn('管理电脑').click()
    await btn('修改本机备注').waitFor()
    expect(await sheet.getByText('连接诊断').count()).toBe(0)
    await page.evaluate(() => window.androidBack())
    await btn('管理电脑').waitFor()
    await page.evaluate(() => window.androidBack())
    await sheet.waitFor({ state: 'detached' })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const previous = await transitions.jsonValue()
    await open()
    await btn('返回舞台').click()
    await sheet.waitFor({ state: 'detached' })
    expect(await transitions.jsonValue()).toEqual(previous)
  })
}, 60000)

test('Android 离线设置复用开关，存储概览区分缓存与离线保存', async () => {
  await withAndroid(offlineBridge, async (page, cdp) => {
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await page.emulateMedia({ colorScheme: 'dark' })
    async function inspect(name) {
      const content = page.locator('.settings-content')
      await page.evaluate(() =>
        Promise.allSettled(
          document
            .getAnimations()
            .filter((a) => a.effect.getTiming().iterations !== Infinity)
            .map((a) => a.finished)
        )
      )
      expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (process.env.DSAKIKO_MOBILE_REPORT) {
        await page.locator('canvas.tap-stars').first().waitFor({ state: 'detached' })
        await page.screenshot({
          scale: 'css',
          path: join(process.env.DSAKIKO_MOBILE_REPORT, name + '.png')
        })
      }
    }
    await btn('展开侧栏').click()
    await btn('设置').click()
    await btn('应用').click()
    const alerts = page.getByRole('switch', { name: '后台回复通知' })
    await alerts.click()
    await expect.poll(() => alerts.getAttribute('aria-checked')).toBe('true')
    expect(await page.getByRole('switch', { name: '接收测试版更新' }).isChecked()).toBe(true)
    const version = page.getByRole('button', { name: /Android 0\.2/ })
    expect(await version.textContent()).not.toContain('(5)')
    await inspect('android-settings')
    for (let i = 0; i < 5; i++) await version.click()
    await btn('扫码检查候选').waitFor()
    expect(await version.textContent()).toContain('(5)')
    await inspect('android-developer')
    await btn('返回设置目录').click()
    await btn('存储空间').click()
    await page.getByText('35.7 MB / 1 GB').waitFor()
    expect(await btn('检查更新').count()).toBe(0)
    expect(await page.getByText(/离线可用|暂无完整舞台/).count()).toBe(0)
    await inspect('android-storage')
    await btn('清理资源缓存').click()
    await page.getByRole('group', { name: '确认本机操作' }).getByText('返回').click()
    await page.locator('.stage-saved summary').first().click()
    await page.getByText(/点击侧栏中对话/).waitFor()
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 640,
      mobile: true,
      deviceScaleFactor: 1
    })
    await inspect('android-storage-small')
  })
}, 60000)

test('手机离线时可核对副本，明确确认后才取消离线保存', async () => {
  await withAndroid(offlineBridge, async (page) => {
    await page.evaluate(() => {
      sessionStorage.setItem(
        'test-stage',
        JSON.stringify({
          version: 1,
          roles: [{ id: 'tomori', name: '高松灯', avatars: [], backgrounds: [], outfits: [] }],
          scenes: [],
          models: [],
          images: [],
          pins: [],
          limit: 1000000000
        })
      )
      const chat = {
        id: 'saved',
        title: '高松灯的对话',
        characterIds: ['tomori'],
        mode: 'single-character',
        revision: 1,
        rows: [],
        replays: []
      }
      sessionStorage.setItem(
        'test-history',
        JSON.stringify({
          version: 1,
          chats: [chat, { ...chat, id: 'missing', title: '另一个对话', rows: undefined }],
          pins: { saved: 'voice' }
        })
      )
    })
    await page.reload()
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await btn('展开侧栏').click()
    const role = page.locator('.home-role').first()
    await role.waitFor()
    if ((await role.getAttribute('aria-expanded')) === 'false') await role.click()
    const unavailable = page.locator('[data-offline-missing]')
    await unavailable.waitFor()
    expect(await unavailable.innerText()).toBe('另一个对话')
    expect(await page.locator('.offline-missing').count()).toBe(1)
    await unavailable.locator('svg').click()
    await page.getByText('连接电脑后即可查看').waitFor()
    await btn('更多：另一个对话').click()
    await page.locator('.mobile-chat-menu:popover-open').waitFor()
    await page.keyboard.press('Escape')
    await btn('设置').click()
    await btn('存储空间').click()
    await page.locator('.stage-saved summary').first().click()
    const saved = page.getByText('已离线保存 · 含语音')
    await saved.waitFor()
    expect(await btn('查看下载大小').count()).toBe(0)
    await btn('取消离线保存').click()
    await page.getByRole('group', { name: '确认取消离线保存' }).getByText('返回').click()
    expect(await saved.isVisible()).toBe(true)
    await btn('取消离线保存').click()
    await btn('确认取消').click()
    await page.getByText(/点击侧栏中对话/).waitFor()
    expect(await saved.count()).toBe(0)
  })
}, 60000)

// 模拟连接失败时可独立检查更新的原生宿主，不发起实际下载。
function updateBridge() {
  sessionStorage.setItem('android-error', '电脑未连接')
  window.updateCalls = []
  window.Sakiko = {
    postMessage(text) {
      const { op, id, channel, candidateId } = JSON.parse(text)
      window.updateCalls.push(JSON.parse(text))
      const version = sessionStorage.getItem('test-version') ?? '0.2.0-beta.1'
      const replies = {
        init: { computers: [], version: '159' },
        appVersion: { updates: true, version, code: 3 },
        scan: sessionStorage.getItem('test-scan'),
        checkUpdate:
          window.testIndexResult ??
          (channel === 'candidate'
            ? {
                available: true,
                channel,
                candidateId,
                versionName: '0.2.0-beta.2',
                versionCode: 4,
                attempts: [
                  { source: 'CDN', httpCode: 200, elapsedMs: 156, reason: '更新信息已验证' }
                ],
                size: 13000000,
                sha256: 'test-apk'
              }
            : { available: false, emptyChannel: channel === 'stable' })
      }
      queueMicrotask(() =>
        window.Sakiko.onmessage({ data: JSON.stringify({ id, value: replies[op] ?? true }) })
      )
    }
  }
}

test('Android 首次更新跟随安装版本，手动选择优先，空渠道单独提示', async () => {
  await withAndroid(updateBridge, async (page) => {
    const beta = page.getByRole('switch', { name: '接收测试版更新' })
    const check = page.getByRole('button', { name: '检查更新' })
    expect(await beta.isChecked()).toBe(true)
    await check.click()
    await page.getByText('当前已是最新版本。').waitFor()
    await beta.click()
    await page.reload()
    expect(await beta.isChecked()).toBe(false)
    await check.click()
    await page.getByText('当前渠道暂无可用更新。').waitFor()
    await page.evaluate(() => {
      localStorage.clear()
      sessionStorage.setItem('test-version', '0.2.0')
    })
    await page.reload()
    expect(await beta.isChecked()).toBe(false)
    await beta.click()
    await page.reload()
    expect(await beta.isChecked()).toBe(true)
  })
}, 60000)

test('检查失败展示具体提示，仅开发者可展开本次逐源结果', async () => {
  await withAndroid(updateBridge, async (page) => {
    const check = page.getByRole('button', { name: '检查更新' })
    const summary = page.getByText('检查详情', { exact: true })
    const problem = '暂未发现更新，部分更新源无法连接。'
    await page.evaluate((checkProblem) => {
      window.testIndexResult = {
        available: false,
        checkProblem,
        attempts: [
          { source: 'CDN', httpCode: 404, elapsedMs: 112, reason: '未找到更新索引' },
          { source: 'GitHub', httpCode: null, elapsedMs: 6015, reason: '连接或读取超时' }
        ]
      }
    }, problem)
    await check.click()
    await page.getByText(problem).waitFor()
    expect(await summary.count()).toBe(0)
    const version = page.getByRole('button', { name: /Android 0\.2/ })
    for (let i = 0; i < 5; i++) await version.click()
    await check.click()
    await summary.waitFor()
    const details = page.locator('.android-check-details')
    expect(await details.getAttribute('open')).toBeNull()
    await summary.click()
    await details.getByText('HTTP 404 · 未找到更新索引').waitFor()
    await details.getByText('无 HTTP 响应 · 连接或读取超时').waitFor()
    await details.getByText('6015 ms').waitFor()
    expect(await details.locator('strong').allTextContents()).toEqual(['CDN', 'GitHub'])
    if (process.env.DSAKIKO_MOBILE_REPORT) {
      await page.locator('canvas.tap-stars').first().waitFor({ state: 'detached' })
      await page.screenshot({
        scale: 'css',
        path: join(process.env.DSAKIKO_MOBILE_REPORT, 'update-check.png')
      })
    }
    await page.getByRole('switch', { name: '接收测试版更新' }).click()
    expect(await summary.count()).toBe(0)
    await page.evaluate(() => {
      window.testIndexResult = {
        available: false,
        checkProblem: '更新信息校验失败，已停止更新。',
        attempts: [{ source: 'CDN', httpCode: 200, elapsedMs: 20, reason: '更新索引签名校验失败' }]
      }
    })
    await check.click()
    await page.getByText('更新信息校验失败，已停止更新。').waitFor()
    await summary.click()
    await details.getByText('HTTP 200 · 更新索引签名校验失败').waitFor()
    expect(await details.getByText('GitHub').count()).toBe(0)
    expect(await page.getByRole('button', { name: '下载安装包' }).count()).toBe(0)
    await page.getByRole('button', { name: '退出开发者模式' }).click()
    expect(await summary.count()).toBe(0)
  })
}, 60000)

test('候选扫码只在本机开发者模式可用，无效二维码不发请求，验收不修改更新渠道', async () => {
  await withAndroid(updateBridge, async (page) => {
    const button = (name) => page.getByRole('button', { name, exact: true })
    const scan = button('扫码检查候选')
    const version = page.getByRole('button', { name: /Android 0\.2/ })
    const checks = () =>
      page.evaluate(() => window.updateCalls.filter((c) => c.op === 'checkUpdate'))
    await version.waitFor()
    expect(await scan.count()).toBe(0)
    for (let i = 0; i < 5; i++) await version.click()
    await scan.waitFor()
    await page.reload()
    await page.evaluate(() => sessionStorage.setItem('test-scan', 'https://invalid.example/1-2'))
    await scan.click()
    await page.getByText(/请扫描 Android 构建摘要/).waitFor()
    expect(await checks()).toEqual([])
    await page.evaluate(() => sessionStorage.setItem('test-scan', '12345-2'))
    await scan.click()
    await page.getByText(/验收候选 · 12345-2/).waitFor()
    await page.getByText('检查详情', { exact: true }).click()
    await page.getByText('候选 · 12345-2', { exact: true }).waitFor()
    await page.getByText('HTTP 200 · 更新信息已验证').waitFor()
    expect(await checks()).toMatchObject([{ channel: 'candidate', candidateId: '12345-2' }])
    await button('下载安装包').click()
    await button('安装更新').waitFor()
    expect(
      await page.evaluate(() => window.updateCalls.filter((c) => c.op === 'downloadUpdate'))
    ).toMatchObject([{ sha256: 'test-apk' }])
    expect(
      await page.evaluate(() => window.updateCalls.some((c) => c.op === 'installUpdate'))
    ).toBe(false)
    await button('检查更新').click()
    await page.getByText('当前已是最新版本。').waitFor()
    expect((await checks()).at(-1).channel).toBe('beta')
    expect(await button('安装更新').count()).toBe(0)
    await button('退出开发者模式').click()
    await page.reload()
    await version.waitFor()
    expect(await scan.count()).toBe(0)
  })
}, 60000)

test('窄屏离线状态独立打开电脑菜单，关闭回到舞台', async () => {
  await withAndroid(offlineBridge, async (page, cdp) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 700,
      mobile: true,
      deviceScaleFactor: 1
    })
    const left = page.getByRole('button', { name: '展开侧栏', exact: true })
    const label = page.locator('.connection-label')
    await label.waitFor()
    const box = await left.boundingBox()
    const status = await label.boundingBox()
    expect(status.x).toBeGreaterThanOrEqual(box.x + box.width)
    expect(status.height).toBeGreaterThanOrEqual(40)
    await label.click({ trial: true })
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await btn('展开聊天记录').click()
    await page.locator('[data-history-progress="1.000"]').waitFor()
    await btn('展开全部记录').click()
    await page.locator('[data-full] .mobile-grip').waitFor()
    for (const width of [320, 384, 430]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 700,
        mobile: true,
        deviceScaleFactor: 1
      })
      await expect
        .poll(async () => Math.round((await page.locator('.history-panel').boundingBox()).height))
        .toBe(700)
      await label.locator('span').evaluate((el) => {
        el.textContent = '正在重新连接电脑'
      })
      const tools = await page.locator('.phone-tools').boundingBox()
      const actions = await page.locator('.mobile-actions').boundingBox()
      const grip = await page.locator('.mobile-grip').boundingBox()
      expect(tools.y).toBeCloseTo(actions.y, 0)
      expect(grip.y).toBeCloseTo(actions.y, 0)
      expect(tools.x + tools.width).toBeLessThanOrEqual(grip.x)
      expect(grip.x + grip.width).toBeLessThanOrEqual(actions.x)
      expect((await page.locator('.history-scroll').boundingBox()).y).toBeGreaterThanOrEqual(
        tools.y + tools.height
      )
    }
    await btn('返回舞台').click()
    await page.locator('.history-panel').waitFor({ state: 'detached' })
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 700,
      mobile: true,
      deviceScaleFactor: 1
    })
    await page.evaluate(() => localStorage.setItem('dsakiko.ui.android.developer', 'true'))
    await label.click()
    const dialog = page.locator('dialog.computer-menu')
    await dialog.waitFor()
    await dialog.evaluate((node) => Promise.allSettled(node.getAnimations().map((a) => a.finished)))
    expect(await dialog.getByText('返回配对页', { exact: true }).isVisible()).toBe(true)
    await dialog.getByRole('button', { name: '管理电脑' }).click()
    expect(await dialog.innerText()).toContain('今天 09:42')
    expect(await dialog.innerText()).toContain('127.0.0.1')
    expect(await dialog.innerText()).not.toMatch(/abc123|18421|断开连接|备用地址/)
    if (process.env.DSAKIKO_MOBILE_REPORT)
      await page.screenshot({ path: join(process.env.DSAKIKO_MOBILE_REPORT, 'pc-summary.png') })
    await dialog.getByRole('button', { name: '本机存储' }).click()
    await dialog.getByRole('status').waitFor()
    await dialog.getByRole('button', { name: '连接详情' }).click()
    await dialog.getByText('abc123').waitFor()
    await dialog.getByText('连接诊断').click()
    await dialog.getByText('局域网发现 · 暂停').waitFor()
    await dialog.getByText('兜底 · 等待重试 · 2 秒后重试').waitFor()
    await page.evaluate(() => window.androidBack())
    await dialog.getByRole('button', { name: '返回舞台' }).click()
    await dialog.waitFor({ state: 'hidden' })
    expect(await left.isVisible()).toBe(true)
  })
})

test('同名电脑用 IP 区分，旧记录省略连接时间，移除需要确认', async () => {
  await withAndroid(offlineBridge, async (page) => {
    await page.evaluate(() => sessionStorage.setItem('test-duplicate', '1'))
    await page.reload()
    await page.locator('.connection-label').click()
    const dialog = page.locator('dialog.computer-menu')
    await dialog.getByText('192.168.0.2', { exact: true }).waitFor()
    expect(await dialog.innerText()).not.toMatch(/abc123|def456/)
    await dialog.getByRole('button', { name: '管理', exact: true }).click()
    await dialog.getByRole('button', { name: '移除本机配对' }).click()
    expect(await dialog.innerText()).not.toContain('上次连接')
    expect(await dialog.getByRole('checkbox').isChecked()).toBe(true)
    await dialog.getByRole('button', { name: '确认移除' }).waitFor()
  })
})

test('离线横屏剧情从右侧打开本机预览，返回手势向右退，取消时回到原位', async () => {
  await withAndroid(offlineBridge, async (page, cdp) => {
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await btn('剧情').click()
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 844,
      height: 390,
      mobile: true,
      deviceScaleFactor: 1
    })
    await btn('展开工具栏').click()
    await btn('切换背景').click()
    const preview = page.locator('dialog.local-look-panel')
    await preview.waitFor()
    await preview.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const box = await preview.boundingBox()
    expect(box.width).toBeLessThan(844 * 0.4)
    expect(box.x).toBeGreaterThan(422)
    await page.evaluate(() => {
      window.androidGesture('start', 7, 0)
      window.androidGesture('move', 7, 0.5)
    })
    await expect.poll(async () => (await preview.boundingBox()).x).toBeGreaterThan(box.x + 50)
    expect((await preview.boundingBox()).y).toBeCloseTo(box.y, 0)
    await page.evaluate(() => window.androidGesture('cancel', 7))
    await expect.poll(async () => (await preview.boundingBox()).x).toBeCloseTo(box.x, 0)
    await page.evaluate(() => {
      window.androidGesture('start', 8, 0)
      window.androidGesture('move', 8, 0.5)
      window.androidGesture('commit', 8)
    })
    await preview.waitFor({ state: 'detached' })
    await btn('退出').waitFor()
  })
})

test('Android 抽屉预见式返回可以中途取消，过期手势不能关闭新页面', async () => {
  await withAndroid(offlineBridge, async (page) => {
    const sidebar = page.locator('.home-sidebar')
    const open = page.getByRole('button', { name: '展开侧栏', exact: true })
    await open.click()
    await sidebar.waitFor()
    async function drag(id) {
      await page.evaluate((n) => {
        window.androidGesture('start', n, 0)
        window.androidGesture('move', n, 0.5)
      }, id)
      await expect.poll(() => sidebar.evaluate((el) => el.style.transform)).toContain('translateX')
    }
    await drag(1)
    await page.evaluate(() => window.androidGesture('cancel', 1))
    await expect.poll(() => sidebar.evaluate((el) => el.style.transform)).toBe('')
    expect(await sidebar.isVisible()).toBe(true)
    await drag(2)
    await page.evaluate(() => window.androidGesture('commit', 1))
    expect(await sidebar.isVisible()).toBe(true)
    await page.evaluate(() => window.androidGesture('commit', 2))
    await open.waitFor()
    expect(await page.locator('.home-page[data-drawer]').count()).toBe(0)
    await open.click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '存储空间', exact: true }).click()
    const directory = page.locator('.settings-sidebar')
    await page.getByRole('button', { name: '返回设置目录' }).waitFor()
    await page.evaluate(() => {
      window.androidGesture('start', 3, 1)
      window.androidGesture('move', 3, 0.5)
    })
    await directory.waitFor()
    expect(await directory.evaluate((el) => el.inert)).toBe(true)
    await page.evaluate(() => window.androidGesture('cancel', 3))
    await directory.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.androidBack())
    await directory.waitFor()
    expect(await directory.evaluate((el) => el.inert)).toBe(false)
    expect(await directory.evaluate((el) => getComputedStyle(el).animationName)).toBe(
      'mobile-page-back'
    )
    await page.getByRole('button', { name: '存储空间', exact: true }).click()
    await page.getByRole('button', { name: '返回设置目录' }).waitFor()
    const offsets = await directory.evaluate(async (el) => {
      window.androidGesture('start', 4, 0)
      window.androidGesture('move', 4, 0.7)
      await new Promise(requestAnimationFrame)
      const initial = el.getBoundingClientRect().x
      window.androidGesture('commit', 4)
      const samples = []
      for (let i = 0; i < 40; i++) {
        await new Promise(requestAnimationFrame)
        if (!el.hidden) samples.push(el.getBoundingClientRect().x - initial)
      }
      return samples
    })
    expect(offsets.length).toBeGreaterThan(2)
    expect(Math.max(...offsets.map(Math.abs))).toBeLessThan(1)
  })
}, 60000)
