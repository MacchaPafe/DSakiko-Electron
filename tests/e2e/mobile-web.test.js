import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { launchRenderer, root } from './electron.js'

async function checkTouchRow(locator) {
  const buttons = await locator.evaluateAll((nodes) =>
    nodes.map((node) => [node.offsetTop, node.offsetWidth, node.offsetHeight])
  )
  expect(buttons).toHaveLength(4)
  expect(new Set(buttons.map(([y]) => y)).size).toBe(1)
  expect(buttons.every(([, w, h]) => w >= 44 && h >= 44)).toBe(true)
}

async function checkMobileSettings(page, btn, resize, touch, shot) {
  async function settle() {
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation.effect.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished)
      )
    )
    if (process.env.DSAKIKO_MOBILE_REPORT) {
      await page.locator('canvas.tap-stars').first().waitFor({ state: 'detached' })
    }
  }
  await btn('资源管理').click()
  await btn('下载中心').waitFor()
  await settle()
  const toolbar = page.locator('.settings-topbar')
  for (const width of [320, 384, 430]) {
    await resize(width, 760)
    await checkTouchRow(toolbar.locator('button'))
    expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await resize(320, 720)
  await shot('resources-small')
  await btn('下载中心').click()
  const filters = page.getByRole('group', { name: '任务类别' })
  await filters.waitFor()
  await settle()
  expect(await filters.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await shot('downloads-small')
  await page.keyboard.press('Escape')
  await btn('返回设置目录').click()
  await btn('语音合成').click()
  const steps = page.getByRole('group', { name: '语音采样步数' })
  await steps.waitFor()
  await settle()
  await checkTouchRow(steps.getByRole('button'))
  await shot('speech-small')
  const speed = page.getByRole('slider', { name: '回复语速' })
  const originalSpeed = await speed.getAttribute('aria-valuenow')
  const track = page.locator('.settings-speech-slider-row .ui-slider').first()
  const box = await track.boundingBox()
  expect(box.height).toBeGreaterThanOrEqual(44)
  const y = box.y + 22
  await touch('touchStart', [box.x + box.width * 0.2, y])
  await touch('touchMove', [box.x + box.width * 0.75, y])
  await touch('touchEnd')
  await expect.poll(() => speed.getAttribute('aria-valuenow')).toBe('1.2')
  await btn('恢复默认语速').click()
  await expect.poll(() => speed.getAttribute('aria-valuenow')).toBe(originalSpeed)
  // 从轨道上纵向滚动时，浏览器接管触摸，语速预览应复原。
  const x = box.x + box.width * 0.8
  await touch('touchStart', [x, box.y + 22])
  await touch('touchMove', [x, box.y - 15])
  await touch('touchMove', [x, box.y - 66])
  await touch('touchEnd')
  await expect
    .poll(() => page.locator('.settings-content').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0)
  await expect.poll(() => speed.getAttribute('aria-valuenow')).toBe(originalSpeed)
}

test.skipIf(!existsSync(join(root, 'resources/builtin-characters/manifest.json')))(
  '3B 网页配对、三档记录、草稿、设置及宽屏恢复',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ds-mobile-'))
    let backend, server, app, page, form
    const errors = []
    const shot = async (name) => {
      if (process.env.DSAKIKO_MOBILE_REPORT)
        await page.screenshot({
          scale: 'css',
          path: join(process.env.DSAKIKO_MOBILE_REPORT, name + '.png')
        })
    }
    try {
      backend = await createCoreBackend({
        appDataRoot: join(dir, 'app'),
        resourceLibraryRoot: join(dir, 'library'),
        cacheRoot: join(dir, 'cache'),
        builtinDirectory: join(root, 'resources/builtin-characters'),
        scanReminders: false,
        agent: {
          inspectContext: async () => ({ fit: 'fits' }),
          async run(request, observer) {
            await observer.onResponse({
              responseId: 'reply-' + request.turnId,
              protocol: {},
              appendParts: [
                {
                  id: 'part-' + request.turnId,
                  kind: 'dialogue',
                  lines: Array.from({ length: 10 }, (_, index) => ({
                    id: 'line-' + index + '-' + request.turnId,
                    speakerId: 'sakiko',
                    formId: form.id,
                    text: '放課後、一緒に練習しませんか。' + index,
                    translation: '放学后，要一起练习吗？',
                    emotion: null,
                    performance: { motion: 'auto', expression: 'auto' }
                  }))
                }
              ]
            })
            return { status: 'completed', usage: null }
          }
        }
      })
      const catalog = backend.setup.getCatalog.bind(backend.setup)
      backend.setup.getCatalog = (options) => catalog({ ...options, refresh: false })
      const features = backend.setup.getFeatureState.bind(backend.setup)
      backend.setup.getFeatureState = async () => ({ ...(await features()), gsvReady: true })
      await backend.onboarding.begin({ path: 'quick' })
      await backend.onboarding.finish()
      const role = await backend.characters.get('sakiko')
      form = role.forms.find((item) => item.id === role.defaultFormId)
      form.models.push({
        ...role.forms.find((item) => item !== form).models[0],
        id: 'trial',
        name: '试穿服装'
      })
      await backend.characters.save(role)
      const modelId = 'fixture-mobile-model-with-a-long-display-name'
      await backend.settings.saveConnection(
        {
          id: 'fixture',
          revision: 0,
          name: '本地回放',
          provider: 'openai-compatible',
          protocol: 'chat',
          baseUrl: 'http://127.0.0.1:9999/v1',
          attachmentTransport: 'inline',
          models: [{ id: modelId, declared: {}, overrides: {} }]
        },
        { kind: 'replace', secret: 'fixture' }
      )
      await backend.settings.update({ generation: { connectionId: 'fixture', modelId } })
      server = await startHttpServer(backend, {
        deviceRoot: join(dir, 'device'),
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
      app = await launchRenderer({ server, directory: dir, rendererUrl: invitation.link })
      page = await app.firstWindow()
      page.on('pageerror', (err) => errors.push(err.message))
      page.setDefaultTimeout(5000)
      const session = await page.context().newCDPSession(page)
      async function resize(width, height) {
        await session.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          mobile: true,
          deviceScaleFactor: 1
        })
      }
      await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      async function touch(type, ...points) {
        await session.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: points.map(([x, y], id) => ({ x, y, id }))
        })
      }
      await resize(390, 844)
      const btn = (name) => page.getByRole('button', { name, exact: true })
      await page.getByText('请在电脑端确认连接。', { exact: true }).waitFor()
      await admin('approve', (await admin('list')).invitation.pending.deviceId)
      await page.locator('.home-canvas[data-stage-state="ready"] canvas').first().waitFor()
      await page.locator('.setup-loading').waitFor({ state: 'detached' })
      const canvas = await page.locator('.home-canvas canvas').first().elementHandle()
      // 直接观察本舞台 WebGL 上下文，排除侧栏头像等其它画布。
      await canvas.evaluate((el) => {
        const gl = el.getContext('webgl2') ?? el.getContext('webgl')
        const draw = gl.drawElements.bind(gl)
        el.draws = 0
        gl.drawElements = (...args) => {
          el.draws++
          return draw(...args)
        }
      })
      const draws = () => canvas.evaluate((el) => el.draws)
      await expect.poll(draws).toBeGreaterThan(0)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.evaluate(() => {
        window.rings = 0
        const start = AudioBufferSourceNode.prototype.start
        AudioBufferSourceNode.prototype.start = function (...args) {
          if (Math.abs(this.buffer?.duration - 0.46) < 0.001) window.rings++
          return start.apply(this, args)
        }
      })
      const rings = () => page.evaluate(() => window.rings)
      await shot('stage')
      await btn('舞台工具').click()
      await page.locator('.stage-toolbar').waitFor()
      await btn('舞台工具').click()
      await page.locator('.stage-toolbar').waitFor({ state: 'detached' })
      await btn('展开侧栏').click()
      await page.locator('canvas.tap-stars').first().waitFor()
      expect(await rings()).toBe(0)
      const sidebar = page.locator('.home-sidebar')
      await sidebar.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      expect((await sidebar.boundingBox()).x).toBeCloseTo(0)
      await shot('drawer')
      await btn('设置').click()
      await btn('画质与性能').click()
      await page.locator('.quality-device-note').waitFor()
      await shot('quality')
      await resize(320, 640)
      await btn('节能').click()
      await expect.poll(() => btn('节能').getAttribute('aria-pressed')).toBe('true')
      await checkTouchRow(page.getByRole('group', { name: '帧率上限' }).getByRole('button'))
      await shot('quality-small')
      await btn('均衡').click()
      await expect.poll(() => btn('均衡').getAttribute('aria-pressed')).toBe('true')
      await btn('返回设置目录').click()
      await checkMobileSettings(page, btn, resize, touch, shot)
      await resize(390, 844)
      await btn('返回设置目录').click()
      await btn('应用').click()
      await page.getByRole('heading', { name: '电脑端下载镜像' }).waitFor()
      const sound = page.getByRole('switch', { name: '按钮音效' })
      const stars = page.getByRole('switch', { name: '点击星光' })
      expect(await sound.getAttribute('aria-checked')).toBe('false')
      expect(await stars.getAttribute('aria-checked')).toBe('true')
      await sound.click()
      await expect.poll(rings).toBe(1)
      await stars.click()
      await expect.poll(() => page.locator('canvas.tap-stars').count()).toBe(0)
      expect(await page.evaluate(() => localStorage.getItem('dsakiko.ui.tapStars'))).toBe('false')
      await stars.click()
      await expect.poll(() => stars.getAttribute('aria-checked')).toBe('true')
      await shot('application')
      await btn('关闭设置').click()
      await btn('角色管理').click()
      await btn('返回角色列表').waitFor()
      const dialog = page.locator('dialog.character-manager-dialog')
      await dialog.evaluate((node) =>
        Promise.allSettled(node.getAnimations().map((a) => a.finished))
      )
      expect(
        await dialog.evaluate((node) => getComputedStyle(node, '::backdrop').backgroundColor)
      ).toBe('rgba(0, 0, 0, 0)')
      async function centeredTitle(width) {
        const title = await dialog.locator('.role-manager > header h2').boundingBox()
        expect(title.x + title.width / 2).toBeCloseTo(width / 2)
        const tabs = await dialog.getByRole('tablist', { name: '管理类别' }).boundingBox()
        expect(tabs.y).toBeGreaterThan(title.y + title.height)
      }
      await centeredTitle(390)
      await shot('role')
      await btn('返回角色列表').click()
      await dialog
        .locator('.role-columns > aside')
        .evaluate((node) => Promise.allSettled(node.getAnimations().map((a) => a.finished)))
      await shot('roles')
      await resize(320, 640)
      await centeredTitle(320)
      await dialog.getByRole('tab', { name: '对话身份' }).click()
      const choices = dialog.locator('.persona-columns nav')
      await choices.waitFor()
      await expect
        .poll(() =>
          choices.evaluate((node) => node.clientHeight - node.lastElementChild.offsetHeight)
        )
        .toBeLessThan(10)
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
      await shot('personas-small')
      await dialog.getByRole('tab', { name: '角色', exact: true }).click()
      await resize(390, 844)
      await page.locator('.role-sort-stack button[value="sakiko"]').click()
      await btn('返回角色列表').click()
      await btn('关闭角色管理').click()
      await dialog.waitFor({ state: 'detached' })
      expect((await sidebar.boundingBox()).x).toBeCloseTo(0)
      await btn('收起侧栏').click()
      await sidebar.waitFor({ state: 'hidden' })
      const input = page.getByRole('textbox', { name: '消息', exact: true })
      await input.fill('草稿')
      await input.press('Enter')
      expect(await input.inputValue()).toBe('草稿\n')
      await btn('输入工具').click()
      await shot('tools')
      await resize(320, 640)
      const toolsPanel = page.locator('.mobile-input-sheet')
      expect(await toolsPanel.locator('.input-quick button').count()).toBe(4)
      expect(await toolsPanel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await toolsPanel.locator('.input-info').first().click()
      await page.getByRole('dialog', { name: '对话模型' }).waitFor()
      expect(await page.locator('dialog[open]').count()).toBe(1)
      await btn('返回输入工具').click()
      const narrowComposer = page.locator('.home-composer')
      expect(await narrowComposer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await shot('tools-small')
      await resize(390, 844)
      await btn('关闭输入工具').click()
      const sheet = page.locator('.history-panel')
      await btn('展开聊天记录').click()
      await page.locator('[data-history-progress="1.000"]').waitFor()
      await shot('half')
      async function keyboard(height) {
        await page.evaluate((h) => {
          const viewport = window.visualViewport
          if (h) Object.defineProperty(viewport, 'height', { value: h, configurable: true })
          else delete viewport.height
          viewport.dispatchEvent(new Event('resize'))
        }, height)
      }
      await input.focus()
      await keyboard(490)
      await expect.poll(async () => Math.round((await sheet.boundingBox()).y)).toBe(186)
      await shot('keyboard')
      const handle = await btn('展开全部记录').boundingBox()
      await touch('touchStart', [handle.x + handle.width / 2, handle.y + 20])
      await touch('touchEnd')
      await expect.poll(async () => Math.round((await sheet.boundingBox()).height)).toBe(490)
      expect(await input.evaluate((el) => el === document.activeElement)).toBe(true)
      await page.keyboard.press('Escape')
      await expect.poll(() => input.evaluate((el) => el === document.activeElement)).toBe(false)
      await keyboard(null)
      await expect.poll(async () => Math.round((await sheet.boundingBox()).height)).toBe(844)
      await page.keyboard.press('Escape')
      await expect.poll(async () => Math.round((await sheet.boundingBox()).height)).toBe(422)
      await btn('展开全部记录').click()
      await expect.poll(async () => Math.round((await sheet.boundingBox()).height)).toBe(844)
      await page.waitForFunction(
        () =>
          document.querySelector('.history-panel').style.getPropertyValue('--sheet-full') === '1'
      )
      const paused = await draws()
      await page.evaluate(async () => {
        for (let n = 0; n < 8; n++) await new Promise(requestAnimationFrame)
      })
      expect(await draws()).toBe(paused)
      await shot('full')
      await btn('返回舞台').click()
      await sheet.waitFor({ state: 'detached' })
      await expect.poll(draws).toBeGreaterThan(paused)
      await page.mouse.click(15, 160)
      expect(await page.locator('.stage-toolbar').count()).toBe(0)
      await btn('舞台工具').click()
      expect(await btn('放大角色').count()).toBe(0)
      expect(await btn('恢复构图').count()).toBe(0)
      await page.mouse.click(15, 160)
      await page.locator('.stage-toolbar').waitFor({ state: 'detached' })
      const toolsButton = await btn('舞台工具').boundingBox()
      await touch('touchStart', [toolsButton.x + 20, toolsButton.y + 20])
      await btn('切换背景').waitFor()
      await shot('stage-tools')
      const backgroundButton = await btn('切换背景').boundingBox()
      await touch('touchMove', [backgroundButton.x + 20, backgroundButton.y + 20])
      await touch('touchEnd')
      await page.getByRole('dialog', { name: '切换舞台背景' }).waitFor()
      await shot('background')
      await page.mouse.click(15, 160)
      await page.locator('.stage-toolbar').waitFor({ state: 'detached' })
      await btn('舞台工具').click()
      await btn('切换服装').click()
      const trial = page.locator('[data-outfit-option]').filter({ hasText: '试穿服装' })
      await trial.click()
      await expect.poll(() => trial.getAttribute('aria-pressed')).toBe('true')
      await shot('outfit')
      await btn('收起服装').click()
      await btn('撤销').click()
      await btn('切换服装').click()
      await expect.poll(() => trial.getAttribute('aria-pressed')).toBe('false')
      await btn('收起服装').click()
      await resize(320, 640)
      await shot('small')
      await btn('隐藏界面').click()
      await page.locator('.home-page[data-clean]').waitFor()
      await touch('touchStart', [12, 120])
      await touch('touchEnd')
      await btn('剧情').waitFor()
      await touch('touchStart', [105, 230], [200, 240])
      await touch('touchMove', [92, 230], [213, 240])
      await touch('touchEnd')
      expect(await btn('切换服装').count()).toBe(0)
      await resize(844, 390)
      await shot('landscape')
      await resize(768, 1024)
      await btn('剧情').waitFor()
      await resize(1024, 768)
      await page.locator('.home-sidebar').waitFor()
      await resize(1200, 800)
      await page.locator('.home-sidebar').waitFor()
      await page.locator('html:not([data-mobile])').waitFor()
      await input.click()
      await page.locator('canvas.tap-stars').first().waitFor()
      expect(await input.inputValue()).toBe('草稿\n')
      expect(await canvas.evaluate((el) => el.isConnected)).toBe(true)
      await resize(390, 844)
      await input.fill('今天练什么曲子？')
      await btn('发送消息').click()
      await page.locator('section.home-subtitle').waitFor()
      await shot('subtitle')
      await btn('本机静音').click()
      const subtitle = page.locator('section.home-subtitle')
      await expect.poll(() => subtitle.locator('.subtitle-signal svg').count()).toBe(0)
      await btn('回放当句对话').click()
      await btn('解除静音并播放').waitFor()
      expect(await btn('本机静音').getAttribute('aria-pressed')).toBe('true')
      await shot('muted-replay')
      await btn('解除静音并播放').click()
      await expect.poll(() => btn('本机静音').getAttribute('aria-pressed')).toBe('false')
      const grip = page.locator('.mobile-grip')
      const box = await grip.boundingBox()
      await touch('touchStart', [190, box.y + 20])
      await touch('touchMove', [190, 430])
      await touch('touchMove', [190, 30])
      await touch('touchEnd')
      await btn('返回舞台').waitFor()
      await btn('返回舞台').click()
      await sheet.waitFor({ state: 'detached' })
      await btn('展开聊天记录').click()
      await page.locator('[data-history-progress="1.000"]').waitFor()
      const list = page.locator('.history-scroll')
      await expect.poll(() => list.locator('.history-message').count()).toBeGreaterThan(8)
      await list.evaluate((el) => {
        el.scrollTop = 30
      })
      await page.locator('.history-latest').waitFor()
      await shot('reading')
      await btn('展开全部记录').click()
      await expect.poll(async () => Math.round((await sheet.boundingBox()).height)).toBe(844)
      expect(await list.evaluate((el) => el.scrollTop)).toBeCloseTo(30, 0)
      await btn('返回舞台').click()
      await sheet.waitFor({ state: 'detached' })
      const camera = (key) =>
        page.evaluate((name) => localStorage.getItem('dsakiko.ui.' + name), key)
      const portrait = await camera('mobile.camera')
      expect(JSON.parse(portrait).length).toBeGreaterThan(0)
      await page.evaluate(() =>
        Object.defineProperty(document.documentElement, 'requestFullscreen', {
          value: undefined,
          configurable: true
        })
      )
      await btn('剧情').click()
      await page.locator('.mobile-rotate').waitFor()
      await resize(844, 390)
      await page.locator('.story-words').waitFor()
      const caption = await page.locator('.story-caption').boundingBox()
      expect(caption.width / 844).toBeCloseTo(0.62, 2)
      expect(caption.x + caption.width / 2).toBeCloseTo(422, 0)
      await shot('story')
      await btn('展开工具栏').click()
      await btn('隐藏界面').click()
      await page.locator('.home-page[data-clean]').waitFor()
      await page.mouse.click(90, 150)
      await page.locator('.home-page[data-clean]').waitFor({ state: 'detached' })
      await btn('展开工具栏').click()
      // 手机可随时切换阅读节奏，完整回放仍等待这一轮结束。
      await page.locator('.story-auto[aria-disabled="false"]').waitFor({ timeout: 48000 })
      if ((await btn('自动').getAttribute('aria-pressed')) === 'true') await btn('自动').click()
      await expect.poll(() => btn('回放').isEnabled(), { timeout: 48000 }).toBe(true)
      await btn('回放').click()
      if (await btn('收起工具栏').isVisible()) await btn('收起工具栏').click()
      const body = page.locator('.mobile-story-body')
      await expect.poll(() => body.innerText()).toContain('0')
      await btn('下一句').waitFor()
      await touch('touchStart', [300, 132], [420, 132])
      await touch('touchMove', [290, 132], [430, 132])
      await touch('touchEnd')
      expect(await body.innerText()).toContain('0')
      const beforeAdvance = await rings()
      expect(beforeAdvance).toBeGreaterThan(1)
      await page.mouse.click(95, 150)
      await expect.poll(() => body.innerText()).toContain('1')
      expect(await rings()).toBe(beforeAdvance)
      await btn('展开工具栏').click()
      await expect.poll(rings).toBe(beforeAdvance + 1)
      await btn('停止').click()
      await btn('收起工具栏').click()
      await page.locator('.story-words').waitFor()
      // 用短视口和大字号检查长台词仍在正文内滚动，姓名和回复入口不被挤走。
      const words = page.locator('.mobile-story-body')
      const largeText = await page.addStyleTag({
        content: '.mobile-story-body .story-words { font-size: 36px !important; }'
      })
      await resize(640, 320)
      // CDP 完成视口设置时，旋转后的布局和逐字台词可能还没绘制到页面。
      await expect
        .poll(() =>
          words.evaluate((el) => ({
            width: window.innerWidth,
            height: window.innerHeight,
            scrollable: el.scrollHeight > el.clientHeight
          }))
        )
        .toEqual({ width: 640, height: 320, scrollable: true })
      await words.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      expect((await btn('回复').boundingBox()).y).toBeGreaterThan(0)
      await largeText.evaluate((el) => el.remove())
      await resize(844, 390)
      await touch('touchStart', [420, 165])
      await touch('touchMove', [444, 165])
      await touch('touchEnd')
      await expect.poll(() => camera('mobile.storyCamera')).not.toBeNull()
      const landscape = await camera('mobile.storyCamera')
      expect(JSON.parse(landscape)[0][1].offsetX).toBeGreaterThan(0)
      expect(await camera('mobile.camera')).toBe(portrait)
      await btn('展开工具栏').click()
      const logButton = btn('剧情记录')
      const rail = await btn('收起工具栏').boundingBox()
      const log = await logButton.boundingBox()
      expect(log.x + log.width).toBeLessThanOrEqual(rail.x + rail.width + 1)
      expect(log.y).toBeGreaterThan(rail.y + rail.height)
      await logButton.click()
      const entries = page.locator('.story-log-list')
      const logBox = await entries.boundingBox()
      const close = btn('关闭剧情记录')
      expect(logBox.x + logBox.width).toBeLessThan((await close.boundingBox()).x)
      await entries.evaluate((el) => {
        el.scrollTop = el.scrollHeight / 2
      })
      await shot('story-log')
      await close.click()
      await btn('回复').click()
      await input.fill('横屏回复')
      await keyboard(112)
      await shot('story-input')
      await btn('输入工具').click()
      await shot('story-input-tools')
      const composer = await page.locator('.home-composer').boundingBox()
      expect(composer.y).toBeGreaterThanOrEqual(0)
      expect(composer.y + composer.height).toBeLessThanOrEqual(112)
      expect(await toolsPanel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await btn('关闭输入工具').click()
      await keyboard(null)
      await btn('收起输入框').click()
      await page.locator('.story-reply[data-draft]').waitFor()
      await page.locator('.story-rail-toggle[aria-expanded="false"]').click()
      await page
        .locator('.story-strip')
        .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      await shot('story-tools')
      await btn('切换背景').waitFor()
      const stageTools = page.getByRole('group', { name: '舞台工具' })
      for (const h of [390, 490]) {
        await resize(844, h)
        const bar = await stageTools.boundingBox()
        const menu = await page.locator('.story-rail').boundingBox()
        expect(bar.x).toBeGreaterThanOrEqual(menu.x)
        expect(bar.x + bar.width).toBeLessThanOrEqual(menu.x + menu.width + 1)
        expect(bar.y + bar.height).toBeLessThanOrEqual(h)
      }
      await resize(844, 390)
      await btn('切换背景').click()
      const backgrounds = page.locator('.background-picker')
      await backgrounds.waitFor()
      expect(await page.locator('.story-rail').isVisible()).toBe(false)
      const picker = await backgrounds.boundingBox()
      expect(picker.width).toBeLessThan(844 * 0.4)
      expect(picker.x).toBeGreaterThan(422)
      await shot('story-background')
      await btn('收起背景').click()
      await btn('退出').click()
      await btn('剧情').waitFor()
      expect(await input.inputValue()).toBe('横屏回复')
      // 模拟网页请求成功后系统自行退出全屏。无全屏能力的路径由上一次进入覆盖。
      await page.evaluate(() => {
        Object.defineProperty(document.documentElement, 'requestFullscreen', {
          value: async () => {
            Object.defineProperty(document, 'fullscreenElement', {
              value: document.documentElement,
              configurable: true
            })
          }
        })
      })
      await btn('剧情').click()
      await btn('回复').waitFor()
      expect(await camera('mobile.camera')).toBe(portrait)
      expect(await camera('mobile.storyCamera')).toBe(landscape)
      await page.evaluate(() => {
        delete document.fullscreenElement
        document.dispatchEvent(new Event('fullscreenchange'))
      })
      await btn('剧情').waitFor()
      expect(await input.inputValue()).toBe('横屏回复')
      await resize(390, 844)
      await btn('展开侧栏').click()
      await page.getByRole('tab', { name: '小剧场' }).click()
      await btn('新建小剧场').click()
      await btn('创建小剧场').waitFor()
      const leftActor = page.getByRole('combobox', { name: '左侧演员', exact: true })
      const originalActor = await leftActor.inputValue()
      await btn('交换两位角色').click()
      expect(await leftActor.inputValue()).not.toBe(originalActor)
      await btn('交换两位角色').click()
      expect(await leftActor.inputValue()).toBe(originalActor)
      await page.waitForFunction(
        () => !document.querySelector('.theatre-cast-grid').closest('dialog').getAnimations().length
      )
      await shot('cast')
      await btn('创建小剧场').click()
      await btn('展开侧栏').waitFor()
      await page.locator('.home-canvas.two-actors[data-stage-state="ready"]').waitFor()
      await btn('生成本场').waitFor()
      await expect
        .poll(async () => {
          const handle = await grip.boundingBox()
          const actions = await page.locator('.theatre-actions').boundingBox()
          return handle.y + handle.height - actions.y
        })
        .toBeLessThanOrEqual(1)
      await shot('duo')
      const pairCamera = () =>
        page.evaluate(() => {
          const key = Object.keys(localStorage).find((k) => k.endsWith('.mobile.theatreCamera'))
          return JSON.parse(localStorage.getItem(key) ?? '[]')
        })
      const theatreId = (await backend.store.list()).find(
        (chat) => chat.mode === 'scripted-dialogue'
      ).id
      const savedFrames = async () =>
        (await backend.store.load(theatreId)).chat.meta.settings.presentation.frames
      const beforeDrag = await savedFrames()
      await btn('舞台工具').click()
      expect(await btn('调整舞台').count()).toBe(0)
      const scene = await backend.conversations.scene((await backend.store.load(theatreId)).chat)
      const canFace = scene.slots.every((slot) => slot.supportsInward)
      const facing = page.getByRole('button', { name: /^切换为(面对面|面向屏幕)$/ })
      expect(await facing.count()).toBe(canFace ? 1 : 0)
      if (canFace) {
        const label = await facing.getAttribute('aria-label')
        await facing.click()
        await expect.poll(() => facing.getAttribute('aria-label')).not.toBe(label)
        await facing.click()
        await expect.poll(() => facing.getAttribute('aria-label')).toBe(label)
      }
      expect(await btn('恢复构图').count()).toBe(0)
      await btn('舞台工具').click()
      await touch('touchStart', [100, 245])
      await touch('touchMove', [130, 255])
      await touch('touchEnd')
      await expect.poll(async () => (await pairCamera()).length).toBe(1)
      await touch('touchStart', [280, 260], [110, 260])
      await touch('touchMove', [310, 268], [100, 268])
      await touch('touchEnd')
      const pair = await pairCamera()
      expect(pair).toHaveLength(2)
      expect(pair[0][1].offsetX).toBeGreaterThan(0)
      expect(pair[1][1].offsetY).toBeGreaterThan(64)
      expect(await savedFrames()).toEqual(beforeDrag)
      expect(await camera('mobile.storyCamera')).toBe(landscape)
      await btn('舞台工具').click()
      await btn('恢复构图').waitFor()
      await btn('舞台工具').click()
      await btn('剧情').click()
      await resize(853, 384)
      if (await btn('展开工具栏').isVisible()) await btn('展开工具栏').click()
      await btn('退出').waitFor()
      const exitBox = await btn('退出').boundingBox()
      expect(exitBox.y + exitBox.height).toBeLessThanOrEqual(384)
      await btn('切换服装').click()
      const panel = page.locator('.stage-wardrobe')
      await panel.waitFor()
      expect((await panel.boundingBox()).x).toBeGreaterThan(425)
      await panel.locator('.stage-wardrobe-list > [role="status"]').waitFor({ state: 'detached' })
      await shot('story-wardrobe')
      await panel.locator('.theatre-actor-tabs button').nth(1).click()
      expect((await panel.boundingBox()).x).toBeLessThan(80)
      await btn('收起服装').click()
      expect(await btn('恢复构图').count()).toBe(0)
      await btn('退出').click()
      await resize(390, 844)
      await btn('展开聊天记录').click()
      await btn('展开全部记录').click()
      await btn('返回舞台').waitFor()
      // 原生返回可用时，聊天记录不应写入浏览历史。
      expect(await page.evaluate(() => history.state?.dsakikoSheet)).toBeUndefined()
      await page.reload()
      await page.locator('.setup-loading').waitFor({ state: 'detached' })
      await btn('返回舞台').waitFor()
      await btn('返回舞台').click()
      await btn('展开聊天记录').waitFor()
      await btn('舞台工具').click()
      await btn('恢复构图').click({ timeout: 5000 })
      await expect.poll(pairCamera).toEqual([])
      expect(await savedFrames()).toEqual(beforeDrag)
      expect(await camera('mobile.camera')).toBe(portrait)
      expect(await btn('恢复构图').count()).toBe(0)
      await btn('舞台工具').click()
      // 小米浏览器的系统返回绕过 CloseWatcher，验证手动收起与浏览器后退不会重复消费。
      await session.send('Emulation.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (Linux; Android 17) Mobile Safari/537.36 XiaoMi/MiuiBrowser/20.34'
      })
      await page.reload()
      await page.locator('html[data-miui] .mobile-grip').waitFor()
      const historyLevel = () => page.evaluate(() => history.state?.dsakikoSheet ?? 0)
      for (let round = 0; round < 2; round++) {
        await btn('展开聊天记录').click()
        await expect.poll(historyLevel).toBe(1)
        await btn('展开全部记录').click()
        await expect.poll(historyLevel).toBe(2)
        if (round === 0) {
          await btn('返回舞台').click()
        } else {
          await page.evaluate(() => history.back())
          await btn('展开全部记录').waitFor()
          await page.evaluate(() => history.back())
        }
        await expect.poll(historyLevel).toBe(0)
        await btn('展开聊天记录').waitFor()
      }
      expect(errors).toEqual([])
    } catch (error) {
      console.log(errors.slice(0, 4))
      if (page) await shot('failure').catch(() => {})
      throw error
    } finally {
      await app?.close()
      await server?.close()
      await backend?.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
  80000
)
