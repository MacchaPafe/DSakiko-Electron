import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import { expect, test } from 'vitest'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'
import { root, windowArgs, visibleWindows } from './electron.js'

test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  '后台启动不创建窗口，释放后仍能访问原服务并恢复草稿',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsakiko-background-'))
    const env = {
      ...process.env,
      DSAKIKO_DATA_DIR: join(directory, 'app'),
      DSAKIKO_RESOURCE_LIBRARY_DIR: join(directory, 'library'),
      DSAKIKO_CACHE_DIR: join(directory, 'cache')
    }
    delete env.DSAKIKO_RESOURCE_ROOT
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    let application, client
    try {
      application = await _electron.launch({
        args: windowArgs([root, '--background', '--user-data-dir=' + join(directory, 'desktop')]),
        env,
        timeout: 15000
      })
      const count = () =>
        application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
      await expect
        .poll(() =>
          application.evaluate(({ ipcMain }) => ipcMain.listenerCount('host:release-window'))
        )
        .toBe(1)
      expect(await count()).toBe(0)
      async function wake() {
        const next = application.waitForEvent('window', { timeout: 10000 })
        await application.evaluate(({ app }) => {
          app.emit('second-instance')
          app.emit('activate')
        })
        return next
      }
      const page = await wake()
      page.setDefaultTimeout(7000)
      await page.getByRole('button', { name: '快速开始', exact: true }).click()
      await page.getByRole('button', { name: '跳过，直接开始', exact: true }).click()
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.getByRole('button', { name: '应用', exact: true }).click()
      const release = page.getByRole('switch', { name: '后台隐藏后进入轻量模式' })
      await release.waitFor()
      expect(await release.getAttribute('aria-checked')).toBe('true')
      if (process.platform === 'darwin') {
        const menu = page.getByRole('button', { name: '仅在菜单栏显示' })
        await menu.click()
        await expect.poll(() => menu.getAttribute('aria-pressed')).toBe('true')
      }
      const start = page.getByRole('switch', { name: '启动后直接在后台运行' })
      await start.click()
      await expect.poll(() => start.getAttribute('aria-checked')).toBe('true')
      const group = page.getByRole('region', { name: '窗口行为' })
      const cards = group.locator('.settings-stack > .settings-card')
      const rows = await group.locator('.settings-switch-row').count()
      expect(rows).toBeGreaterThanOrEqual(3)
      expect(await cards.count()).toBe(rows)
      const boxes = await cards.evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().toJSON())
      )
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i].top).toBeGreaterThan(boxes[i - 1].bottom)
      }
      await group.screenshot({
        path: join(root, 'test-results/background-settings.png'),
        scale: 'css'
      })
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.getByRole('textbox', { name: '消息' }).fill('输入框草稿')
      const connection = await page.evaluate(async () => {
        if (navigator.platform.startsWith('Win'))
          await window.dsakikoHost.setWindowCloseBehavior('tray')
        sessionStorage.setItem('dsakiko.home.draft.v1.new:test', '未提交的文字')
        sessionStorage.setItem('reading.test', '123')
        sessionStorage.setItem('private', '不应进入快照')
        return window.dsakikoHost.getBackendConnection()
      })
      client = createBackendClient(connection)
      const before = await client.notices.list()
      await application.evaluate(({ BrowserWindow }) => {
        // 不调整生产计时参数，仅在测试进程截获这一次五分钟定时器。
        const schedule = globalThis.setTimeout
        globalThis.setTimeout = (fn, delay, ...args) => {
          if (delay !== 300000) return schedule(fn, delay, ...args)
          globalThis.setTimeout = schedule
          return schedule(fn, 100, ...args)
        }
        BrowserWindow.getAllWindows()[0].close()
      })
      await expect.poll(count, { timeout: 5000 }).toBe(0)
      expect((await client.notices.list()).runtimeId).toBe(before.runtimeId)
      const restored = await wake()
      await restored.getByRole('button', { name: '设置', exact: true }).waitFor({ timeout: 8000 })
      expect(await count()).toBe(1)
      expect(
        await restored.evaluate(() => window.dsakikoHost.getBackgroundSettings())
      ).toMatchObject({
        startHidden: true,
        menuOnly: process.platform === 'darwin'
      })
      expect(
        await restored.getByRole('textbox', { name: '消息' }).inputValue({ timeout: 4000 })
      ).toBe('输入框草稿')
      expect(
        await restored.evaluate(() => [
          sessionStorage.getItem('dsakiko.home.draft.v1.new:test'),
          sessionStorage.getItem('reading.test'),
          sessionStorage.getItem('private')
        ])
      ).toEqual(['未提交的文字', '123', null])
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('host:open-devices')
      })
      await restored.locator('.settings-content[data-section="devices"]').waitFor({ timeout: 4000 })
      if (!visibleWindows) await application.evaluate(() => globalThis.checkQuietWindows())
    } finally {
      client?.close()
      await application?.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)
