import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { launchRenderer, root } from './electron.js'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { turboPackages } from '../helpers/turbo-packages.js'

test('角色包直接安装、按人格选择合成方式，卸载共享版本前核对依赖', async () => {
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
    await dialog.getByRole('button', { name: '资源管理', exact: true }).click()
    const sakiko = dialog.locator('[id="settings-resource-voice.sakiko"]')
    await sakiko.getByRole('button', { name: '安装', exact: true }).click()
    await sakiko.getByRole('button', { name: '管理语音' }).waitFor()
    const forms = async () => (await backend.characters.get('sakiko')).forms
    expect(
      (await forms()).every(
        (form) => form.voice?.sharedSovits === 'v5turbo' && !form.voice.sovitsWeights
      )
    ).toBe(true)
    await sakiko.getByRole('button', { name: '管理语音' }).click()
    const sample = vi
      .spyOn(backend.conversations, 'previewReading')
      .mockRejectedValueOnce(new Error('试听测试'))
    await dialog.getByRole('button', { name: '试听', exact: true }).click()
    await expect
      .poll(() => sample.mock.calls[0])
      .toEqual([
        'sakiko',
        expect.stringContaining('ごきげんよう'),
        { formId: 'black', language: 'ja' }
      ])
    await expect
      .poll(() => dialog.getByRole('button', { name: '试听', exact: true }).isEnabled())
      .toBe(true)
    sample.mockRestore()
    const edit = dialog.getByRole('button', { name: '自定义语音' })
    await edit.click()
    const recording = dialog
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: '默认参考录音' }) })
    await recording.locator('summary').click()
    const saved = (await forms())[0].voice.defaultReference.text
    await recording.getByLabel('录音对应文本').fill('尚未保存。')
    const preview = dialog.getByRole('button', { name: '生成试听', exact: true })
    await preview.click()
    const attempt = vi
      .spyOn(backend.conversations, 'previewReading')
      .mockRejectedValueOnce(new Error('试听测试'))
    await preview.click()
    await expect
      .poll(() => attempt.mock.calls.at(-1)?.[2]?.draft?.voice.defaultReference.text)
      .toBe('尚未保存。')
    attempt.mockRestore()
    const back = dialog.getByRole('button', { name: '返回', exact: true })
    await back.click()
    await back.click()
    await dialog.getByRole('button', { name: '放弃修改' }).click()
    expect((await forms())[0].voice.defaultReference.text).toBe(saved)
    await edit.click()
    const models = dialog.getByText('语音模型', { exact: true })
    await models.click()
    await dialog.getByRole('button', { name: '下载 V2 Pro Plus' }).click()
    await expect.poll(async () => !!(await forms())[0].voice.sovitsWeights).toBe(true)
    await edit.click()
    await models.click()
    const choice = dialog
      .getByRole('group', { name: '合成方式' })
      .getByRole('button', { name: /^V2 Pro Plus/ })
    await choice.click()
    await dialog.getByRole('button', { name: '返回', exact: true }).click()
    await dialog.getByRole('button', { name: '放弃修改' }).click()
    expect((await forms())[0].voiceMode).toBeUndefined()
    await edit.click()
    await models.click()
    await choice.click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await forms())[0].voiceMode).toBe('original')
    expect((await forms())[1].voiceMode).toBeUndefined()
    await dialog.getByRole('button', { name: '关闭角色管理' }).click()
    await dialog.getByText('语音引擎与模型管理').click()
    const version = dialog.locator('[id="settings-resource-gsv.v5turbo"]')
    const more = version.getByRole('button', { name: 'V5 Turbo的更多操作' })
    await more.click()
    expect(await dialog.getByRole('menuitem', { name: '查看依赖详情' }).count()).toBe(0)
    await dialog.getByRole('menuitem', { name: '卸载此版本' }).click()
    await version.getByText(/爱音.*将改用其他语音模型/).waitFor()
    await version.getByText(/白祥.*将无法用语音回复/).waitFor()
    vi.spyOn(backend.assets.collector, 'remove').mockRejectedValueOnce(new Error('busy'))
    await version.getByRole('button', { name: '仍然卸载' }).click()
    await expect
      .poll(async () => !!(await backend.setup.installations())['gsv.v5turbo'])
      .toBe(false)
    expect((await backend.setup.installations())['voice.anon']).toBeTruthy()
    await version.getByText('V5 Turbo 已卸载').waitFor()
    await version.getByText(/1 个文件未能删除/).waitFor()
    await version.getByRole('button', { name: '知道了' }).click()
    await version.getByText('V5 Turbo 已卸载').waitFor({ state: 'detached' })
    await sakiko.getByRole('button', { name: '管理语音' }).click()
    await dialog
      .getByRole('group', { name: '角色人格' })
      .getByRole('button', { name: '白祥' })
      .click()
    await dialog.getByRole('button', { name: '补齐语音资源' }).click()
    await dialog.getByRole('button', { name: '试听', exact: true }).waitFor()
    expect((await forms())[0].voiceMode).toBe('original')
  } finally {
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
