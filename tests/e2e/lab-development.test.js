import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { expect, test } from 'vitest'
import { launchElectron, root } from './electron.js'

test('开发版实验室只提供角色手电筒，开关即时生效并在刷新后保留', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-development-'))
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
    for (const name of ['快速开始', '跳过，直接开始', '设置', '实验室']) await btn(name).click()
    const toggle = page.getByRole('switch', { name: '角色手电筒', exact: true })
    const tools = page.getByRole('group', { name: '手电筒工具' })
    await toggle.waitFor()
    expect(await page.locator('.lab-item').count()).toBe(1)
    expect(await toggle.isChecked()).toBe(false)
    await toggle.click()
    await btn('关闭设置').click()
    await tools.waitFor()
    await page.reload()
    await tools.waitFor()
    await btn('设置').click()
    await btn('实验室').click()
    expect(await toggle.isChecked()).toBe(true)
    await toggle.click()
    await btn('关闭设置').click()
    await tools.waitFor({ state: 'detached' })
    expect(errors).toEqual([])
  } finally {
    await desktop?.close()
    await vite.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60000)
