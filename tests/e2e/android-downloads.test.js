import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { launchElectron, root } from './electron.js'

test('未开启连接时也能下载 Android，返回后保留配对码和焦点', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-android-download-'))
  const env = {
    ...process.env,
    DSAKIKO_DATA_DIR: join(directory, 'data'),
    DSAKIKO_RESOURCE_LIBRARY_DIR: join(directory, 'library'),
    DSAKIKO_CACHE_DIR: join(directory, 'cache')
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let desktop
  try {
    desktop = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'electron')],
      env
    })
    const page = await desktop.firstWindow()
    page.setDefaultTimeout(6000)
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    await click('快速开始')
    await click('跳过，直接开始')
    await desktop.evaluate(({ net, shell }) => {
      const fetch = net.fetch.bind(net)
      net.fetch = (url, options) =>
        String(url).includes('/android/')
          ? Promise.resolve(new Response(null, { status: 404 }))
          : fetch(url, options)
      shell.openExternal = async (url) => {
        globalThis.opened = url
      }
    })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.copied = text
          }
        }
      })
    })
    await click('设置')
    await click('连接设备')
    const entry = page.getByRole('button', { name: '下载客户端' })
    await entry.waitFor()
    await entry.click()
    const dialog = page.getByRole('dialog', { name: '下载手机客户端' })
    await dialog.getByText('Android 版暂未发布。').waitFor()
    expect(await page.locator('dialog[open]').count()).toBe(1)
    await dialog.getByRole('button', { name: 'GitHub' }).click()
    expect(await desktop.evaluate(() => globalThis.opened)).toBe(
      'https://github.com/MacchaPafe/DSakiko-Electron/releases'
    )
    await desktop.evaluate(({ ipcMain }) => {
      const stable = {
        version: '0.2.0',
        beta: false,
        url: 'https://example.org/stable.apk',
        page: 'https://example.org/stable'
      }
      const beta = {
        version: '0.2.1-beta.1',
        beta: true,
        url: 'https://example.org/beta.apk',
        page: 'https://example.org/beta'
      }
      ipcMain.removeHandler('host:android-downloads')
      ipcMain.handle('host:android-downloads', () => ({ packages: [stable, beta], problem: false }))
    })
    await click('重试')
    await dialog.getByText('数字小祥 · Android 0.2.0').waitFor()
    const qr = dialog.locator('.device-qr svg')
    const stable = await qr.innerHTML()
    await dialog.getByRole('tab', { name: '测试版' }).click()
    await dialog.getByText('数字小祥 · Android 0.2.1-beta.1').waitFor()
    expect(await qr.innerHTML()).not.toBe(stable)
    await click('复制链接')
    await dialog.getByText('已复制').waitFor()
    expect(await page.evaluate(() => window.copied)).toBe('https://example.org/beta.apk')
    await click('GitHub')
    expect(await desktop.evaluate(() => globalThis.opened)).toBe('https://example.org/beta')
    await page.keyboard.press('Escape')
    await entry.waitFor()
    expect(await entry.evaluate((node) => node === document.activeElement)).toBe(true)
    const phone = page.getByRole('switch', { name: '手机客户端', exact: true })
    expect(await phone.getAttribute('aria-checked')).toBe('false')
    await page.evaluate(() =>
      window.dsakikoHost.manageDevices('configureNative', { interfaces: [''] })
    )
    await phone.click()
    const code = page.locator('.device-access .device-qr svg')
    const before = await code.innerHTML()
    await entry.click()
    await dialog.getByText('数字小祥 · Android 0.2.0').waitFor()
    expect(await code.isVisible()).toBe(false)
    await click('返回连接设备')
    await code.waitFor()
    expect(await code.innerHTML()).toBe(before)
  } finally {
    await desktop?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
