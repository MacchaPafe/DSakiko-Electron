import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import wavefile from 'wavefile'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { launchRenderer, root } from './electron.js'

const output = process.env.DSAKIKO_STAGE_REPORT
const phrase = '放課後、もう一度あの曲を一緒に練習してもいいですか。'

async function prepare(directory) {
  let form
  const backend = await createCoreBackend({
    appDataRoot: join(directory, 'app'),
    resourceLibraryRoot: join(directory, 'library'),
    cacheRoot: join(directory, 'cache'),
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
              lines: [0, 1].map((i) => ({
                id: 'line-' + i + '-' + request.turnId,
                speakerId: 'sakiko',
                formId: form.id,
                text: phrase,
                translation: '放学后，可以再一起练那首曲子吗？',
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
  await backend.onboarding.begin({ path: 'quick' })
  await backend.onboarding.finish()
  const role = await backend.characters.get('sakiko')
  form = role.forms.find((item) => item.id === role.defaultFormId)
  form.models.push({
    ...role.forms.find((item) => item !== form).models[0],
    id: 'second-look',
    name: '备用服装'
  })
  await backend.characters.save(role)
  for (const [i, name] of ['灯', '立希', '乐奈', '初华', '睦', '海铃', '若麦'].entries()) {
    await backend.characters.save({
      id: 'guest-' + i,
      name,
      revision: 0,
      bangDreamId: null,
      subtitle: i === 0 ? '天文部' : name,
      defaultFormId: 'default',
      forms: [
        {
          id: 'default',
          displayName: name,
          description: '无模型测试',
          avatar: null,
          models: [],
          defaultModelId: null,
          voice: null
        }
      ]
    })
  }
  for (let i = 0; i < 2; i++)
    await backend.conversations.createChat({
      title: '放学后',
      characterIds: ['anon'],
      mode: 'single-character'
    })
  await backend.settings.saveConnection(
    {
      id: 'fixture',
      revision: 0,
      name: '本地回放',
      provider: 'openai-compatible',
      protocol: 'chat',
      baseUrl: 'http://127.0.0.1:9999/v1',
      attachmentTransport: 'inline',
      models: [
        {
          id: 'fixture',
          declared: {
            contextTokens: 10000,
            reasoning: { status: 'supported' },
            reasoningEfforts: ['low', 'medium', 'high'],
            reasoningDefault: 'medium'
          },
          overrides: {}
        },
        { id: 'openai/gpt-5.4', declared: {}, overrides: {} },
        { id: 'deepseek-flash', declared: {}, overrides: {} }
      ]
    },
    { kind: 'replace', secret: 'fixture' }
  )
  await backend.settings.update({ generation: { connectionId: 'fixture', modelId: 'fixture' } })
  const get = backend.setup.getCatalog.bind(backend.setup)
  backend.setup.getCatalog = (options) => get({ ...options, refresh: false })
  return backend
}

function instrument() {
  const counts = { plays: 0, frames: [], caches: { read: 0, write: 0 }, canvases: 0 }
  window.stageCounts = counts
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (...args) {
    counts.plays++
    this.addEventListener(
      'playing',
      () => {
        counts.playing = true
      },
      { once: true }
    )
    return play.apply(this, args)
  }
  for (const [method, key] of [
    ['getItem', 'read'],
    ['setItem', 'write']
  ]) {
    const original = Storage.prototype[method]
    Storage.prototype[method] = function (...args) {
      if (String(args[0]).includes('live2d-bounds')) counts.caches[key]++
      return original.apply(this, args)
    }
  }
  const seen = new WeakSet()
  let last
  function frame(t) {
    const canvas = document.querySelector('.home-canvas canvas')
    if (canvas && !seen.has(canvas)) {
      seen.add(canvas)
      counts.canvases++
    }
    if (last) counts.frames.push(t - last)
    last = t
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

test('十角色主页在布局和历史切换时保留画布、逐句来源与音轨', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stage-foundation-'))
  let app, server, backend
  const report = []
  try {
    if (output) await mkdir(output, { recursive: true })
    backend = await prepare(directory)
    server = await startHttpServer(backend, { origins: ['null', 'file://'] })
    app = await launchRenderer({ server, directory, home: true })
    const page = await app.firstWindow()
    page.setDefaultTimeout(6500)
    const errors = []
    const actorPixels = () =>
      page
        .locator('.home-canvas canvas')
        .first()
        .evaluate(
          (canvas) =>
            new Promise((resolve) =>
              requestAnimationFrame(() => {
                const sample = document.createElement('canvas')
                sample.width = 96
                sample.height = 64
                const ctx = sample.getContext('2d')
                ctx.drawImage(canvas, 0, 0, 96, 64)
                const { data } = ctx.getImageData(0, 0, 96, 64)
                resolve(data.filter((channel, i) => i % 4 === 3 && channel > 128).length)
              })
            )
        )
    page.on('pageerror', (e) => errors.push(e.message))
    let models = 0
    page.on('request', (r) => {
      if (/\.moc3?(\?|$)/.test(r.url())) models++
    })
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const ready = async () => {
      await page.locator('.home-canvas[data-stage-state="ready"] canvas').first().waitFor()
      await page.locator('.setup-loading').waitFor({ state: 'detached' })
    }
    async function mark(name) {
      if (!output) return
      const sample = await page.evaluate(() => {
        const c = window.stageCounts
        const frames = c.frames.splice(0).sort((a, b) => a - b)
        return {
          ...c,
          frames: frames.length,
          p50: frames[Math.floor(frames.length * 0.5)],
          p95: frames[Math.floor(frames.length * 0.95)],
          time: performance.now(),
          heap: performance.memory?.usedJSHeapSize,
          dpr: devicePixelRatio,
          width: innerWidth,
          height: innerHeight
        }
      })
      report.push({ name, models, ...sample })
      await page.screenshot({ scale: 'css', path: join(output, name + '.png') })
    }
    await page.addInitScript(instrument)
    await ready()
    if (output) {
      const runtime = await app.evaluate(() => ({
        os: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        node: process.versions.node
      }))
      report.push({
        name: 'initial',
        ...runtime,
        time: await page.evaluate(() => performance.now())
      })
      await page.screenshot({ path: join(output, 'initial.png') })
    }
    models = 0
    if (output) {
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage))
          if (key.includes('live2d-bounds')) localStorage.removeItem(key)
      })
      await page.reload()
      await ready()
      await mark('cold')
    }
    await page.reload()
    await ready()
    await mark('warm')
    expect(await page.locator('.home-role').count()).toBe(10)
    const input = page.getByRole('textbox', { name: '消息' })
    await page.locator('.home-role[aria-current] .role-frame').waitFor()
    await mark('portrait')
    const activeFrame = page.locator('.home-role[aria-current] .role-frame')
    const portrait = await activeFrame.elementHandle()
    const originalUrl = await activeFrame.getAttribute('src')
    const anon = page.locator('.home-role').filter({ hasText: '爱音' })
    const sakiko = page.locator('.home-role').filter({ hasText: '祥子' })
    const settle = () =>
      page.locator('.home-navigation').evaluate((nav) =>
        Promise.allSettled(
          nav
            .getAnimations({ subtree: true })
            .filter((a) => Number.isFinite(a.effect?.getComputedTiming()?.endTime))
            .map((a) => a.finished)
        )
      )
    await anon.click()
    await settle()
    expect((await anon.boundingBox()).height).toBe(54)
    expect(await anon.locator('.home-role-label small').count()).toBe(0)
    expect((await sakiko.boundingBox()).height).toBe(80)
    await sakiko.click()
    await settle()
    const folded = btn('展开舞台工具')
    const opened = btn('收起舞台工具')
    const storyEntry = btn('进入剧情模式')
    const stage = page.locator('.home-stage')
    const stageBounds = await stage.boundingBox()
    const rect = await folded.boundingBox()
    const storyRect = await storyEntry.boundingBox()
    expect(rect.x + rect.width).toBeCloseTo(stageBounds.x + stageBounds.width - 24, 0)
    expect(rect.y - stageBounds.y).toBeLessThan(80)
    expect(storyRect.x + storyRect.width).toBeLessThan(rect.x)
    expect(storyRect.y + storyRect.height / 2).toBeCloseTo(rect.y + 20, 0)
    // 剧情按钮拖动后不触发点击，工具栏留在原处。
    await page.mouse.move(storyRect.x + 28, storyRect.y + 20)
    await page.mouse.down()
    await page.mouse.move(storyRect.x - 132, storyRect.y + 90, { steps: 6 })
    await page.mouse.up()
    const movedStory = await storyEntry.boundingBox()
    expect(movedStory.x).toBeCloseTo(storyRect.x - 160, 0)
    expect(movedStory.y).toBeCloseTo(storyRect.y + 70, 0)
    expect(await folded.boundingBox()).toEqual(rect)
    await storyEntry.click()
    await page.locator('.story-rail').waitFor()
    await page.keyboard.press('Escape')
    await folded.waitFor()
    await expect.poll(() => storyEntry.evaluate((el) => el === document.activeElement)).toBe(true)
    await page.mouse.move(rect.x + 20, rect.y + 20)
    await page.mouse.down()
    await page.mouse.move(rect.x - 160, 155, { steps: 6 })
    await page.mouse.up()
    const moved = await folded.boundingBox()
    expect(moved.y).toBeCloseTo(135, 0)
    await folded.click()
    expect(await opened.boundingBox()).toEqual(moved)
    await page.mouse.move(moved.x + 20, moved.y + 20)
    await page.mouse.down()
    await page.mouse.move(moved.x - 56, moved.y + 36, { steps: 6 })
    await page.mouse.up()
    const dragged = await opened.boundingBox()
    expect(dragged.x).toBeCloseTo(moved.x - 76, 0)
    expect(dragged.y).toBeCloseTo(moved.y + 16, 0)
    // 在动画结束、React 尚未移除多余按钮的交接帧检查裁剪，等收起后再截图会漏掉闪烁。
    const closing = await opened.evaluate(async (button) => {
      const bar = button.closest('.stage-toolbar')
      button.click()
      await new Promise(requestAnimationFrame)
      const motion = bar
        .getAnimations()
        .find((animation) => animation.effect.getKeyframes().some((frame) => frame.clipPath))
      const last = motion?.effect.getKeyframes().at(-1).clipPath
      const easing = motion?.effect.getTiming().easing
      if (motion) await motion.finished
      return {
        last,
        easing,
        clippedAtFinish:
          bar.hasAttribute('data-folded') || getComputedStyle(bar).clipPath !== 'none'
      }
    })
    // 两倍像素密度下合成层可能把绝对像素行程减半，不能仅以动画完成作为判断。
    if (closing.last) {
      expect(closing.last).toContain('%')
      expect(closing.easing).toBe('linear')
    }
    expect(closing.clippedAtFinish).toBe(true)
    const compactBar = page.locator('.stage-toolbar[data-folded]')
    await compactBar.waitFor()
    expect(await compactBar.evaluate((bar) => getComputedStyle(bar).clipPath)).toBe('none')
    expect(await folded.boundingBox()).toEqual(dragged)
    await folded.click()
    await opened.click()
    expect(await folded.boundingBox()).toEqual(dragged)
    await page.mouse.move(dragged.x + 20, dragged.y + 20)
    await page.mouse.down()
    await page.mouse.move(rect.x + 20, rect.y + 20, { steps: 6 })
    await page.mouse.up()
    expect(await folded.boundingBox()).toEqual(rect)
    const composer = page.locator('.home-composer')
    const modelControl = page.getByRole('combobox', { name: '对话模型' })
    expect(await modelControl.isVisible()).toBe(false)
    expect((await composer.boundingBox()).height).toBeLessThanOrEqual(52)
    const originalInput = await input.elementHandle()
    await input.click()
    await modelControl.waitFor()
    await modelControl.click()
    await page.getByRole('option', { name: 'deepseek-flash', exact: true }).click()
    expect(await modelControl.inputValue()).toBe('Flash')
    expect(await modelControl.getAttribute('aria-expanded')).toBe('false')
    expect(await originalInput.evaluate((el) => el === document.activeElement)).toBe(true)
    await modelControl.click()
    await page.getByRole('option', { name: 'fixture', exact: true }).click()
    await page.locator('.home-canvas').click({ position: { x: 140, y: 150 } })
    await expect.poll(() => modelControl.isVisible()).toBe(false)
    await btn('展开舞台工具').click()
    await btn('切换服装').click()
    await btn('备用服装 V3').click()
    await btn('备用服装 V3 当前').waitFor()
    await ready()
    await page.locator('.home-role[aria-current] .role-frame').waitFor()
    expect(await portrait.evaluate((el) => el.isConnected)).toBe(true)
    expect(await activeFrame.getAttribute('src')).toBe(originalUrl)
    await mark('outfit')
    await expect.poll(actorPixels).toBeGreaterThan(300)
    await page.keyboard.press('Escape')
    await btn('收起舞台工具').click()
    await input.fill('一起练习吗？')
    await btn('发送消息').click()
    const subtitle = page.locator('.home-subtitle')
    await page.locator('.subtitle-text').waitFor()
    expect(await modelControl.isVisible()).toBe(false)
    expect(await originalInput.evaluate((el) => el.isConnected)).toBe(true)
    const canvas = await page.locator('.home-canvas canvas').first().elementHandle()
    const initial = models
    await btn('展开聊天记录').click()
    const rows = page.locator('.history-assistant')
    await rows.nth(1).waitFor()
    {
      const keys = await rows.evaluateAll((els) => els.map((el) => el.dataset.lineKey))
      expect(keys[0]).toBeTruthy()
      expect(keys[0]).not.toBe(keys[1])
      await expect.poll(() => subtitle.getAttribute('data-line-key')).toBe(keys[0])
      const spoken = subtitle.locator('.subtitle-text .spoken')
      await expect.poll(() => spoken.count()).toBeGreaterThan(0)
      expect(await spoken.count()).toBeLessThan(Array.from(phrase).length)
      await expect
        .poll(() => subtitle.getAttribute('data-line-key'), { timeout: 9000 })
        .toBe(keys[1])
    }
    await btn('收起聊天记录').click()
    await page.locator('.home-stage').evaluate((el) =>
      Promise.allSettled(
        el
          .getAnimations({ subtree: true })
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming()?.endTime))
          .map((a) => a.finished)
      )
    )
    const settled = async (open) => {
      await expect
        .poll(() => stage.getAttribute('data-history-progress'))
        .toBe(open ? '1.000' : null)
    }
    await settled(false)
    await mark('day')
    const composerBefore = await input.boundingBox()
    await btn('展开聊天记录').click()
    // 台词还在移动时底板就应可见，避免仅在到达终点前几帧闪现。
    await page.waitForFunction(() => {
      const panel = document.querySelector('.history-panel')
      if (!panel?.querySelector('.history-message[data-landing]')) return false
      const progress = Number(panel.closest('.home-stage').dataset.historyProgress)
      const opacity = Number(getComputedStyle(panel).opacity)
      return progress < 0.72 && opacity > 0.1 && opacity < 0.8
    })
    await settled(true)
    expect((await input.boundingBox()).y).toBeCloseTo(composerBefore.y, 0)
    await mark('docked')
    await btn('收起聊天记录').click()
    await page.waitForFunction(
      () => Number(document.querySelector('.home-stage').dataset.historyProgress) < 0.8
    )
    await btn('展开聊天记录').click()
    await settled(true)
    expect(await canvas.evaluate((el) => el.isConnected)).toBe(true)
    await btn('收起聊天记录').click()
    await settled(false)
    await btn('展开舞台工具').click()
    await btn('进入剧情模式').click()
    await page.locator('.story-words').waitFor()
    await page.keyboard.press('Escape')
    await subtitle.waitFor()
    await btn('停止生成').waitFor({ state: 'detached', timeout: 18000 })
    await input.fill('保留这段草稿')
    for (let i = 0; i < 6; i++) {
      await btn('展开聊天记录').click()
      if (i === 2) {
        await settled(true)
        const historyBox = await page.locator('.history-panel').boundingBox()
        const barBox = await page.locator('.stage-toolbar').boundingBox()
        expect(barBox.x + barBox.width).toBeLessThan(historyBox.x)
        await mark('history')
      }
      await btn('收起聊天记录').click()
    }
    await btn('收起舞台工具').click()
    await settled(false)
    expect(await folded.boundingBox()).toEqual(rect)
    await mark('stage')
    // 连续改变舞台宽度时复用已分配的 WebGL 缓冲；停稳后恢复精确的像素尺寸。
    const bufferChanges = await stage.evaluate(async (host) => {
      const layer = host.querySelector('.home-canvas')
      const canvas = layer.querySelector('canvas')
      const initial = canvas.width
      const initialStyle = layer.style.right
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const sizes = new Set()
      for (let i = 1; i <= 10; i++) {
        layer.style.right = i * 4 + 'px'
        await frame()
        sizes.add(canvas.width)
      }
      await new Promise((resolve) => setTimeout(resolve, 180))
      const smaller = canvas.width < initial
      layer.style.right = initialStyle
      await new Promise((resolve) => setTimeout(resolve, 180))
      return { count: sizes.size, smaller, restored: initial === canvas.width }
    })
    expect(bufferChanges.smaller).toBe(true)
    expect(bufferChanges.restored).toBe(true)
    expect(bufferChanges.count).toBeLessThan(5)
    await page.keyboard.press('ControlOrMeta+,')
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.waitFor()
    await btn('画质与性能').click()
    const lighting = settings.getByRole('group', { name: '场景光照' })
    const savedQuality = () =>
      page.evaluate(async () => (await window.dsakikoHost.getUiPreferences()).stageQuality)
    expect(await lighting.getByRole('button', { name: '完整' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    await lighting.getByRole('button', { name: '关闭' }).click()
    await expect.poll(savedQuality).toMatchObject({ preset: 'custom', custom: { lighting: 'off' } })
    await btn('节能').click()
    await expect.poll(savedQuality).toMatchObject({ preset: 'power' })
    await settings.getByText('下次启动应用后生效').waitFor()
    await btn('自定义').click()
    await expect.poll(savedQuality).toMatchObject({ preset: 'custom', custom: { lighting: 'off' } })
    await settings.getByText('下次启动应用后生效').waitFor({ state: 'detached' })
    await btn('高画质').click()
    await expect.poll(savedQuality).toMatchObject({ preset: 'high' })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await btn('应用').click()
    const stars = settings.getByRole('switch', { name: '点击星光' })
    const sound = settings.getByRole('switch', { name: '按钮音效' })
    const flashes = settings.locator('canvas.tap-stars')
    expect(await stars.getAttribute('aria-checked')).toBe('true')
    expect(await sound.getAttribute('aria-checked')).toBe('false')
    expect((await flashes.last().boundingBox()).width).toBe(160)
    await stars.click()
    await expect.poll(() => stars.getAttribute('aria-checked')).toBe('false')
    await expect.poll(() => flashes.count(), { timeout: 3000 }).toBe(0)
    expect(
      await page.evaluate(async () => (await window.dsakikoHost.getUiPreferences()).tapStars)
    ).toBe(false)
    await btn('应用').click()
    expect(await flashes.count()).toBe(0)
    await stars.click()
    await expect.poll(() => stars.getAttribute('aria-checked')).toBe('true')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await btn('应用').click()
    expect(await flashes.count()).toBe(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const themes = settings.getByRole('group', { name: '界面主题' })
    await themes.getByRole('button', { name: '浅色' }).click()
    await expect.poll(() => page.locator('html').getAttribute('data-theme')).toBe('light')
    await page.emulateMedia({ colorScheme: 'dark' })
    const bg = () =>
      page.locator('.home-sidebar').evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(await bg()).toBe('rgb(250, 249, 246)')
    await themes.getByRole('button', { name: '跟随系统' }).click()
    await expect.poll(bg).toBe('rgb(34, 36, 45)')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(bg).toBe('rgb(250, 249, 246)')
    await themes.getByRole('button', { name: '深色' }).click()
    await expect.poll(() => page.locator('html').getAttribute('data-theme')).toBe('dark')
    await themes.scrollIntoViewIfNeeded()
    await themes.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect.poll(bg).toBe('rgb(34, 36, 45)')
    await mark('settings-dark')
    const labs = settings.getByRole('button', { name: '实验室', exact: true })
    await labs.click()
    await settings.getByRole('article', { name: '角色手电筒' }).waitFor()
    expect(await settings.locator('.lab-item').count()).toBe(1)
    const flashlight = settings.getByRole('switch', { name: '角色手电筒' })
    expect(await flashlight.getAttribute('aria-checked')).toBe('false')
    await flashlight.click()
    await btn('关闭设置').click()
    await page.locator('.torch-tools').getByText('面部跟踪').waitFor()
    const backgroundMask = btn('压暗背景')
    const actorLight = btn('角色受光')
    expect(await backgroundMask.getAttribute('aria-pressed')).toBe('false')
    expect(await actorLight.getAttribute('aria-pressed')).toBe('true')
    const light = page.locator('.torch-layer')
    await page.locator('.torch-layer[hidden] + .home-canvas + .torch-points').waitFor()
    await btn('显示定位点').click()
    const chin = page.locator('.torch-markers [data-point=chin]')
    await chin.waitFor()
    expect(await page.locator('.torch-markers i').count()).toBe(5)
    const head = await chin.boundingBox()
    const aim = head.x + 30
    await page.mouse.move(aim, head.y)
    await page.keyboard.down('Shift')
    await page.mouse.click(aim, head.y)
    await page.keyboard.up('Shift')
    expect(await btn('固定光源位置').getAttribute('aria-pressed')).toBe('true')
    const position = () => light.evaluate((el) => el.style.getPropertyValue('--beam-x'))
    await expect.poll(position).not.toBe('50%')
    const frozen = await position()
    await btn('切换到暖光').click()
    await page.locator('.torch-layer[data-tone="warm"]').waitFor({ state: 'attached' })
    expect(await position()).toBe(frozen)
    await mark('flashlight')
    await actorLight.click()
    expect(await actorLight.getAttribute('aria-pressed')).toBe('false')
    expect(await light.isVisible()).toBe(false)
    expect(await chin.isVisible()).toBe(true)
    await backgroundMask.click()
    await light.waitFor()
    expect(await actorLight.getAttribute('aria-pressed')).toBe('false')
    await actorLight.click()
    expect(await light.isVisible()).toBe(true)
    expect(await actorLight.getAttribute('aria-pressed')).toBe('true')
    await backgroundMask.click()
    await light.waitFor({ state: 'hidden' })
    expect(await position()).toBe(frozen)
    await btn('手电筒电源').click()
    await light.waitFor({ state: 'detached' })
    await page.locator('.torch-points').waitFor({ state: 'detached' })
    await btn('手电筒电源').click()
    await chin.waitFor()
    expect(await backgroundMask.getAttribute('aria-pressed')).toBe('false')
    expect(await actorLight.getAttribute('aria-pressed')).toBe('true')
    await page.keyboard.press('ControlOrMeta+,')
    await labs.click()
    await flashlight.click()
    await light.waitFor({ state: 'detached' })
    await page.locator('.torch-tools').waitFor({ state: 'detached' })
    await btn('关闭设置').click()
    await expect.poll(actorPixels).toBeGreaterThan(300)
    expect(await page.locator('.home-stage').evaluate((el) => el.scrollLeft)).toBe(0)
    await page.locator('.home-role[aria-current] .role-frame').waitFor()
    await mark('night')
    await anon.click()
    await page.locator('.home-brand').hover()
    await settle()
    const footer = page.locator('.home-sidebar-actions')
    const bounds = await footer.boundingBox()
    backend.setup.downloadJobs.publish({
      id: 'ui-preview',
      kind: 'download',
      status: 'running',
      phase: 'downloading',
      download: { bytes: 42, totalBytes: 100, components: [] }
    })
    const tasks = page.locator('.home-sidebar-tasks')
    await tasks.getByText('42%').waitFor()
    await mark('download')
    const setUpdate = (phase) =>
      app.evaluate(
        ({ BrowserWindow }, phase) =>
          BrowserWindow.getAllWindows()[0].webContents.send('host:update-state', {
            phase,
            version: '9.8.7',
            percent: 100
          }),
        phase
      )
    await setUpdate('ready')
    await tasks.getByText('更新就绪').waitFor()
    expect(await footer.boundingBox()).toEqual(bounds)
    expect(await tasks.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await mark('browse')
    backend.setup.downloadJobs.publish({
      id: 'ui-second',
      kind: 'download',
      status: 'paused',
      download: { components: [] }
    })
    await expect.poll(() => tasks.locator('.home-download-count').innerText()).toBe('2')
    expect(await tasks.getByText('42%').count()).toBe(0)
    await mark('multiple')
    backend.setup.downloadJobs.remove('ui-second')
    await setUpdate('current')
    backend.setup.downloadJobs.remove('ui-preview')
    await tasks.waitFor({ state: 'hidden' })
    await sakiko.click()
    await settle()
    await page.getByRole('combobox', { name: '对话模型' }).click()
    await page.getByRole('group', { name: '思考强度' }).waitFor()
    await mark('models')
    await page.keyboard.press('Escape')
    await btn('收起侧栏').click()
    await expect.poll(actorPixels).toBeGreaterThan(300)
    await mark('wide')
    await btn('展开侧栏').click()
    expect(await input.inputValue()).toBe('保留这段草稿')
    expect(await canvas.evaluate((c) => c.isConnected)).toBe(true)
    expect(models).toBe(initial)
    const selected = await page.evaluate(
      async () => (await window.dsakikoHost.getUiPreferences()).navigation.chatId
    )
    // 实际导入背景并经原有访问租约解码，验证跨源取色、暗场保护与快速切换。
    const background = async (start, end) => {
      const payload = await page.evaluate(
        ([left, right]) => {
          const c = document.createElement('canvas')
          c.width = 128
          c.height = 96
          const context = c.getContext('2d')
          const gradient = context.createLinearGradient(0, 0, c.width, 0)
          gradient.addColorStop(0, left)
          gradient.addColorStop(1, right)
          context.fillStyle = gradient
          context.fillRect(0, 0, c.width, c.height)
          return c.toDataURL().split(',')[1]
        },
        [start, end]
      )
      const { asset } = await backend.assets.importAsset(
        {
          kind: 'bytes',
          bytes: Buffer.from(payload, 'base64'),
          name: 'light.png',
          mediaType: 'image/png'
        },
        'stage-test',
        'chat-image'
      )
      return asset
    }
    const setBackground = (background) =>
      backend.conversations.patchSettings(selected, { presentation: { background } })
    const dim = () =>
      stage.locator('.stage-scrim').evaluate((el) => Number(getComputedStyle(el).opacity))
    const cool = await background('#253149', '#10203d')
    const warm = await background('#966755', '#ffedc1')
    await setBackground(cool)
    await expect.poll(dim).toBeLessThan(0.08)
    await mark('cool')
    await setBackground(warm)
    await expect.poll(dim).toBeGreaterThan(0.12)
    await expect.poll(actorPixels).toBeGreaterThan(300)
    await mark('warm-light')
    await setBackground(cool)
    await setBackground(null)
    await expect.poll(dim).toBeGreaterThan(0.1)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await btn('展开聊天记录').click()
    await settled(true)
    expect(await page.locator('[data-landing]').count()).toBe(0)
    await btn('收起聊天记录').click()
    await settled(false)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    expect(await canvas.evaluate((el) => el.isConnected)).toBe(true)
    const { chat } = await backend.store.load(selected)
    const wav = new wavefile.WaveFile()
    const tone = Int16Array.from({ length: 80000 }, (_, i) =>
      Math.round(Math.sin(i * 0.12) * (2800 + 2600 * Math.sin(i / 1850)))
    )
    wav.fromScratch(1, 16000, '16', tone)
    const { asset } = await backend.assets.importAsset(
      { kind: 'bytes', name: 'stage.wav', mediaType: 'audio/wav', bytes: wav.toBuffer() },
      'stage-test',
      'audio'
    )
    const [first, second] = chat.turns[0].messages[1].parts.find((p) => p.kind === 'dialogue').lines
    first.audio = { asset, durationMs: 5000 }
    second.translation = 'また明日。'
    const copied = await backend.conversations.saveCopy(chat)
    await page.evaluate(
      (id) =>
        window.dsakikoHost.setUiPreference('navigation', {
          characterId: 'sakiko',
          chatId: id,
          tab: 'single-character'
        }),
      copied
    )
    await page.reload()
    await ready()
    expect(await bg()).toBe('rgb(34, 36, 45)')
    await page.locator('.subtitle-text').waitFor()
    await btn('展开聊天记录').click()
    await rows.nth(1).waitFor()
    const old = await rows.first().getAttribute('data-line-key')
    expect(await subtitle.getAttribute('data-line-key')).toBe(
      await rows.nth(1).getAttribute('data-line-key')
    )
    await btn('回放本轮回复').click()
    await expect.poll(() => page.evaluate(() => window.stageCounts.plays)).toBe(1)
    await expect.poll(() => subtitle.getAttribute('data-line-key')).toBe(old)
    // play() 调用时媒体可能仍在缓冲，分析器也可能只读到静音。等到实际播放再比较采样。
    await page.waitForFunction(() => window.stageCounts.playing, null, { timeout: 3000 })
    const wave = page.locator('.subtitle-signal svg[data-speech=active] path')
    const path = await wave.getAttribute('d')
    await expect.poll(() => wave.getAttribute('d'), { timeout: 2000 }).not.toBe(path)
    const playing = await page.locator('.home-canvas canvas').first().elementHandle()
    if (await btn('收起聊天记录').isVisible()) await btn('收起聊天记录').click()
    await settled(false)
    await mark('voice')
    await btn('展开聊天记录').click()
    await settled(true)
    await btn('收起聊天记录').click()
    await settled(false)
    await btn('展开舞台工具').click()
    await btn('进入剧情模式').click()
    await mark('story')
    await page.keyboard.press('Escape')
    await subtitle.waitFor()
    expect(await subtitle.getAttribute('data-line-key')).toBe(old)
    expect(await playing.evaluate((c) => c.isConnected)).toBe(true)
    expect(await page.evaluate(() => window.stageCounts.plays)).toBe(1)
    const name = page.locator('.home-role[aria-current] .home-role-name')
    await page.getByRole('tab', { name: '小剧场' }).click()
    expect(await btn('收起聊天记录').isVisible()).toBe(false)
    await btn('展开聊天记录').click()
    await settled(true)
    await page.getByRole('tab', { name: '对话', exact: true }).click()
    // 切换页签后记录仍保留到收起动画结束，低帧率时不能在点击返回的同一帧判定。
    await settled(false)
    expect(await btn('收起聊天记录').isVisible()).toBe(false)
    await page.getByRole('tab', { name: '小剧场' }).click()
    await btn('收起聊天记录').waitFor()
    await page.getByRole('tab', { name: '对话', exact: true }).click()
    expect(await name.innerText()).toContain('祥子')
    // 直接观察原图片节点，避免切换时先显示头像再重建相同内容的图片也能通过。
    const face = await anon.locator('.role-frame').elementHandle()
    const before = await face.getAttribute('src')
    await anon.click()
    await btn('暂无回复').first().click()
    await expect.poll(() => name.innerText()).toContain('爱音')
    await ready()
    await settle()
    expect(await face.evaluate((el) => el.isConnected)).toBe(true)
    expect(await activeFrame.getAttribute('src')).toBe(before)
    await btn('暂无回复').last().click()
    await ready()
    await settle()
    expect(await face.evaluate((el) => el.isConnected)).toBe(true)
    expect(await activeFrame.getAttribute('src')).toBe(before)
    if (await btn('收起舞台工具').isVisible()) await btn('收起舞台工具').click()
    await page.locator('.home-brand').hover()
    expect(await anon.locator('.home-role-label small').innerText()).toBe('Anon')
    await mark('anon')
    // 同名的自建角色使用自己的副标题，重复主标题时不留空行。
    for (const roleName of ['灯', '立希']) {
      const group = page.locator('.home-role-group').filter({ has: btn(roleName) })
      await group.locator('.home-role').click()
      await group.locator('.home-new-chat').click()
      await expect.poll(() => name.innerText()).toBe(roleName)
      const labels = group.locator('.home-role-label small')
      expect(await labels.allTextContents()).toEqual(roleName === '灯' ? ['天文部'] : [])
      if (roleName === '灯') {
        await btn('角色管理').click()
        const manager = page.getByRole('dialog', { name: '角色管理' })
        expect(await manager.getByLabel('副标题', { exact: true }).inputValue()).toBe('天文部')
        if (output)
          await manager.screenshot({ path: join(output, 'subtitle-editor.png'), scale: 'css' })
        await btn('关闭角色管理').click()
      }
    }
    // 模拟旧版本已保存的左下角开关，冷启动不能被新版默认位置替换。
    await page.evaluate(() =>
      window.dsakikoHost.setUiPreference('toolbarAnchor', {
        x: 0.1,
        y: 0.85,
        orientation: 'vertical',
        reverse: false
      })
    )
    await page.reload()
    await folded.waitFor()
    const restored = await folded.boundingBox()
    const legacyBounds = await stage.boundingBox()
    expect(restored.x + 20).toBeCloseTo(legacyBounds.x + legacyBounds.width * 0.1, 0)
    expect(restored.y + 20).toBeCloseTo(legacyBounds.y + legacyBounds.height * 0.85, 0)
    await folded.click()
    expect(await opened.boundingBox()).toEqual(restored)
    expect((await btn('拖动舞台工具栏').boundingBox()).y).toBeLessThan(restored.y)
    expect(errors).toEqual([])
  } finally {
    if (output) await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2))
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 60000)
