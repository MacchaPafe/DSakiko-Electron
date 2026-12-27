import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { launchRenderer, root } from './electron.js'

test('附加资源只在公共引擎上提示等待，切换完成后原页自动更新', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-speech-runtime-'))
  let backend, server, app
  let run = 0
  try {
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      resourceLibraryRoot: join(directory, 'library'),
      cacheRoot: join(directory, 'cache'),
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false,
      setupOptions: { platform: 'darwin', arch: 'arm64' },
      connectSpeech: async () => ({ runId: String(++run), residentLimit: 1 }),
      restartSpeech: async () => null
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    const components = backend.setup.catalog.components.bind(backend.setup.catalog)
    vi.spyOn(backend.setup.catalog, 'components').mockImplementation((options) =>
      components({ ...options, refresh: false })
    )
    await backend.speech.warmup()
    await backend.speech.markRuntimeChanged()
    server = await startHttpServer(backend, { origins: ['null', 'file://'] })
    app = await launchRenderer({ server, directory, home: true })
    const page = await app.firstWindow()
    page.setDefaultTimeout(7500)
    await page.getByRole('main', { name: '数字小祥主页' }).waitFor()
    await page.locator('.setup-loading[data-covering-home]').waitFor({ state: 'detached' })
    await page.keyboard.press('ControlOrMeta+,')
    const dialog = page.getByRole('dialog', { name: '设置' })
    await dialog.getByRole('button', { name: '资源管理', exact: true }).click()
    await dialog.getByText('语音引擎与模型管理').click()
    const message = '将在下次语音合成时自动生效'
    const hint = dialog.locator('#settings-resource-gsv').getByText(message)
    await hint.waitFor()
    expect(await dialog.getByText(message).count()).toBe(1)
    expect(await dialog.getByText('已安装，等待生效').count()).toBe(0)
    await backend.speech.applyRuntimeChange()
    await backend.speech.warmup()
    await hint.waitFor({ state: 'detached' })
    await backend.speech.markRuntimeChanged()
    await hint.waitFor()
    expect(await dialog.getByText(message).count()).toBe(1)
  } finally {
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
