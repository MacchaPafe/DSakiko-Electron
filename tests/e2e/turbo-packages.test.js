import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { launchRenderer, root } from './electron.js'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { turboPackages } from '../helpers/turbo-packages.js'

test('安装共享模型可按角色取消，语音包默认跟随，角色管理可手动关闭', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-turbo-'))
  let backend, server, app
  try {
    const { setupOptions, fetch, voice } = turboPackages()
    voice('sakiko')
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      resourceLibraryRoot: join(directory, 'library'),
      cacheRoot: join(directory, 'cache'),
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false,
      setupOptions,
      fetch
    })
    await backend.onboarding.getState()
    await backend.onboarding.begin({ path: 'quick' })
    const plan = await backend.setup.createPlan({
      kind: 'download',
      selection: ['voice.anon', 'voice.soyo']
    })
    await backend.setup.start(plan.id)
    await expect.poll(async () => (await backend.setup.getJob(plan.id)).status).toBe('succeeded')
    await backend.onboarding.finish()
    server = await startHttpServer(backend, { origins: ['null', 'file://'] })
    app = await launchRenderer({ server, directory, home: true })
    const page = await app.firstWindow()
    page.setDefaultTimeout(6000)
    await page.getByRole('main', { name: '数字小祥主页' }).waitFor()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: '附加资源下载', exact: true }).click()
    await dialog
      .locator('[id="settings-resource-gsv.v5turbo"]')
      .getByRole('button', { name: '安装', exact: true })
      .click()
    const choices = dialog.getByRole('group', { name: '安装后为以下角色启用 V5 Turbo' })
    const soyo = choices.getByRole('checkbox', { name: /素世/ })
    expect(await choices.getByRole('checkbox', { name: /爱音/ }).isChecked()).toBe(true)
    expect(await soyo.isChecked()).toBe(true)
    await soyo.click()
    await dialog.getByRole('button', { name: '开始下载' }).click()
    await expect.poll(() => backend.settings.get('v5TurboDisabledCharacters')).toEqual(['soyo'])
    await dialog.getByRole('button', { name: '返回设置' }).click()
    await dialog
      .locator('[id="settings-resource-voice.sakiko"]')
      .getByRole('button', { name: '安装推荐语音包' })
      .click()
    const recommended = dialog.getByRole('checkbox', { name: /安装后使用 V5 Turbo/ })
    expect(await recommended.isChecked()).toBe(true)
    await recommended.click()
    await dialog.getByRole('button', { name: '下载并应用' }).click()
    await expect
      .poll(() => backend.settings.get('v5TurboDisabledCharacters'))
      .toEqual(['soyo', 'sakiko'])
    await dialog.getByRole('button', { name: '返回设置' }).click()
    await dialog.getByRole('button', { name: '关闭设置' }).click()
    await page.getByRole('button', { name: '角色管理', exact: true }).click()
    await dialog.locator('button[data-sort-id="anon"]').click()
    const toggle = dialog.getByRole('switch', { name: '此角色使用 V5 Turbo' })
    await expect.poll(() => toggle.isChecked()).toBe(true)
    await toggle.click()
    await expect.poll(() => backend.settings.get('v5TurboDisabledCharacters')).toContain('anon')
  } finally {
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
