import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { expect, test } from 'vitest'
import { launchElectron, root } from './electron.js'

// 轻量渲染宿主不安装正式窗口的导航保护。必须在真正的主进程里验证开发页面刷新。
test('开发模式下预配置实验、即时启停、保留数据并由宿主刷新页面', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-development-'))
  const output = process.env.DSAKIKO_LAB_REPORT
  let desktop
  const vite = await createServer({
    configFile: false,
    root: join(root, 'src/renderer'),
    resolve: { alias: { '@': join(root, 'src/renderer/src') } },
    define: { __ENABLE_FAKE_DIAGNOSTICS__: 'false' },
    plugins: [react(), tailwindcss()],
    server: { host: '127.0.0.1', port: 0 }
  })
  try {
    await vite.listen()
    const env = {
      ...process.env,
      DSAKIKO_DATA_DIR: join(directory, 'data'),
      DSAKIKO_CACHE_DIR: join(directory, 'cache'),
      DSAKIKO_RESOURCE_LIBRARY_DIR: join(directory, 'library'),
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:' + vite.httpServer.address().port
    }
    delete env.ELECTRON_RUN_AS_NODE
    desktop = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'profile')],
      env
    })
    const page = await desktop.firstWindow()
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const toggle = (name) => page.getByRole('switch', { name, exact: true })
    const sidebar = page
      .getByRole('navigation', { name: '设置分类' })
      .getByRole('group', { name: '实验性功能' })
    const nav = sidebar.getByRole('button', { name: '舞台帧率' })
    const meter = page.locator('.lab-overlays [aria-label="舞台帧率"]')
    const ratesWithTime = /^舞台 [1-9]\d* FPS · \d+\.\d ms\n页面 [1-9]\d* FPS · \d+\.\d ms$/
    const capture = async (name) => {
      if (!output) return
      await mkdir(output, { recursive: true })
      await page.locator('.settings-layout').evaluate((element) =>
        Promise.allSettled(
          element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished)
        )
      )
      await page
        .locator('.settings-layout')
        .screenshot({ path: join(output, name + '.png'), scale: 'css' })
    }
    for (const name of ['快速开始', '跳过，直接开始', '设置', '实验室']) await btn(name).click()
    await sidebar.waitFor()
    expect(await nav.count()).toBe(0)
    // 模拟卡片增多后的长列表，核对返回时的滚动位置和焦点。
    const style = await page.addStyleTag({ content: '.lab-page{padding-top:555px}' })
    const panel = page.locator('.settings-content')
    await panel.evaluate((el) => {
      el.scrollTop = 280
    })
    await btn('详细设置').click()
    await btn('右上').click()
    await btn('0.25 秒').click()
    await toggle('显示平均帧时间').click()
    await expect.poll(() => toggle('显示平均帧时间').isChecked()).toBe(true)
    expect(await btn('实验室').getAttribute('aria-current')).toBe('page')
    expect(await meter.count()).toBe(0)
    await capture('before')
    await page.keyboard.press('Escape')
    await btn('详细设置').waitFor()
    expect(await btn('详细设置').evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await panel.evaluate((el) => el.scrollTop)).toBe(280)
    await style.evaluate((el) => el.remove())
    await toggle('舞台帧率').click()
    await nav.waitFor()
    await expect.poll(() => meter.textContent()).toMatch(ratesWithTime)
    expect(await meter.getAttribute('data-position')).toBe('right')
    await capture('labs')
    await nav.click()
    await btn('顶部居中').click()
    await expect.poll(() => meter.getAttribute('data-position')).toBe('center')
    await capture('active')
    await toggle('显示平均帧时间').click()
    await expect.poll(() => meter.textContent()).toMatch(/^舞台 \d+ FPS\n页面 \d+ FPS$/)
    await toggle('显示平均帧时间').click()
    await expect.poll(() => meter.textContent()).toMatch(ratesWithTime)
    await btn('返回实验室').click()
    await btn('详细设置').click()
    expect(await nav.getAttribute('aria-current')).toBe('page')
    await btn('返回实验室').click()
    await toggle('舞台帧率').click()
    await nav.waitFor({ state: 'detached' })
    await meter.waitFor({ state: 'detached' })
    await toggle('启动计时').click()
    await btn('立即刷新').click()
    // 模拟一次无错误返回、但未完成导航的刷新。入口应在超时后恢复可用。
    await desktop.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      const reload = contents.reload
      contents.reload = () => {
        contents.reload = reload
      }
    })
    await btn('确认刷新').click()
    await page.getByText(/页面没有完成刷新/).waitFor()
    const start = await page.evaluate(() => performance.timeOrigin)
    await btn('确认刷新').click()
    await page.locator('.lab-overlays span').filter({ hasText: '启动' }).waitFor()
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(start)
    await btn('设置').click()
    await btn('实验室').click()
    expect(await sidebar.getByRole('button').count()).toBe(1)
    await btn('详细设置').click()
    expect(await btn('顶部居中').getAttribute('aria-pressed')).toBe('true')
    expect(await btn('0.25 秒').getAttribute('aria-pressed')).toBe('true')
    expect(await toggle('显示平均帧时间').isChecked()).toBe(true)
    await btn('返回实验室').click()
    await toggle('舞台帧率').click()
    await expect.poll(() => meter.textContent()).toMatch(ratesWithTime)
    expect(await meter.getAttribute('data-position')).toBe('center')
    expect(errors).toEqual([])
  } finally {
    await desktop?.close()
    await vite.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60000)
