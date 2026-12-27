import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { launchRenderer, root } from './electron.js'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'

test('自动选择角色依赖，匹配角色可覆盖内置称呼和恢复通用读音', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-readings-'))
  let backend, server, app
  try {
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      resourceLibraryRoot: join(directory, 'library'),
      cacheRoot: join(directory, 'cache'),
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false,
      setupOptions: {
        platform: 'darwin',
        arch: 'arm64',
        runtimes: { 'gsv.darwin-arm64-cpu': { available: true, version: 'test', files: [] } }
      }
    })
    const components = backend.setup.catalog.components.bind(backend.setup.catalog)
    vi.spyOn(backend.setup.catalog, 'components').mockImplementation((options) =>
      components({ ...options, refresh: false })
    )
    server = await startHttpServer(backend, { origins: ['null', 'file://'] })
    app = await launchRenderer({ server, directory, home: true })
    const page = await app.firstWindow()
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.getByRole('button', { name: '快速开始', exact: true }).click()
    await page.getByRole('heading', { name: '添加语音功能' }).waitFor()
    const anon = page.getByRole('checkbox', { name: '爱音' })
    expect(await page.getByRole('checkbox', { name: /GPT-SoVITS|V5 Turbo/ }).count()).toBe(0)
    await anon.click()
    await page.getByText(/共享资源/).waitFor()
    await anon.click()
    await expect.poll(() => page.locator('.setup-estimate-value').innerText()).toBe('0.00 MB')
    expect(await anon.isChecked()).toBe(false)
    vi.spyOn(backend.setup, 'gsvReady').mockResolvedValue(true)
    await page.getByRole('button', { name: '跳过，直接开始', exact: true }).click()
    await page.getByRole('main', { name: '数字小祥主页' }).waitFor()
    await page.keyboard.press('ControlOrMeta+,')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: '语音合成', exact: true }).click()
    const devices = dialog.getByRole('group', { name: '语音推理设备' })
    for (const [label, value] of [
      ['CPU', 'cpu'],
      ['Apple MPS', 'mps'],
      ['自动', 'auto']
    ]) {
      const button = devices.getByRole('button', { name: label, exact: true })
      await button.click()
      await expect.poll(() => backend.settings.get('speechStartup.gptSovits.device')).toBe(value)
      await expect.poll(() => button.getAttribute('aria-pressed')).toBe('true')
      expect(await dialog.getByRole('group', { name: '语音推理精度' }).innerText()).toBe('FP32')
    }
    const turboSpeed = dialog.getByRole('slider', { name: 'V5 Turbo 语速' })
    expect(await turboSpeed.count()).toBe(0)
    await dialog.getByText('日语读音与角色称呼').click()
    const editor = dialog.locator('.reading-editor')
    const speaker = editor.getByRole('combobox', { name: '说话角色' })
    await speaker.click()
    await page.getByRole('option', { name: '爱音', exact: true }).click()
    expect(await speaker.inputValue()).toBe('爱音')
    const tabs = editor.getByRole('group', { name: '规则类型' })
    const widths = await tabs
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.offsetWidth))
    expect(widths).toHaveLength(2)
    expect(Math.abs(widths[0] - widths[1])).toBeLessThanOrEqual(1)
    expect(widths[0] + widths[1]).toBeGreaterThan((await tabs.boundingBox()).width * 0.9)
    const line = editor.locator('output')
    await expect.poll(() => line.textContent()).toBe('りっきー、そろそろやすもっか？')
    const entry = editor.getByRole('row').filter({ hasText: '立希' })
    await entry.getByRole('button', { name: '编辑' }).click()
    await editor.getByLabel('朗读为').fill('たきちゃん')
    await editor.getByRole('button', { name: '保存' }).click()
    await expect.poll(() => line.textContent()).toContain('たきちゃん')
    await entry.getByRole('button', { name: '停用' }).click()
    await expect.poll(() => line.textContent()).toBe('たき、そろそろやすもっか？')
    await entry.getByRole('button', { name: '恢复' }).click()
    await expect.poll(() => line.textContent()).toContain('りっきー')
    await editor.getByRole('button', { name: '读音纠正' }).click()
    await editor.getByLabel('搜索读音').fill('休もっか')
    expect(await editor.getByRole('row').count()).toBe(2)
    await dialog.getByRole('button', { name: '关闭设置' }).click()
    const owner = await backend.assets.createTemporaryOwner('draft')
    async function model(name) {
      const path = join(directory, name)
      await writeFile(path, name)
      return (await backend.assets.importAsset({ kind: 'local-file', path }, owner, 'model')).asset
    }
    const v5turbo = { baseSovits: await model('v5turbo.pth'), vocoder: await model('voc.pth') }
    const role = await backend.characters.get('anon')
    role.forms[0].inactiveVoice = {
      sovitsWeights: await model('original.pth'),
      gptWeights: await model('anon.ckpt'),
      voiceStyles: {
        polite: {
          name: '礼貌',
          description: '正式场合',
          defaultReference: { audio: null, text: 'こんにちは。', language: 'ja' },
          deliveries: { quiet: { audio: null, text: 'あの。', language: 'ja' } }
        }
      },
      emotions: {}
    }
    const original = await backend.characters.save(role)
    await page.getByRole('button', { name: '角色管理', exact: true }).click()
    const manager = page.getByRole('dialog', { name: '角色管理' })
    await manager.locator('button[data-sort-id="anon"]').click()
    const edit = manager.getByRole('button', { name: '自定义语音' })
    const voice = page.getByRole('dialog', { name: '自定义语音' })
    await edit.click()
    await voice.getByText('语音模型', { exact: true }).click()
    const turbo = voice.getByRole('button', { name: /^V5 Turbo/ })
    expect(await turbo.isDisabled()).toBe(true)
    await voice.getByRole('button', { name: '返回', exact: true }).click()
    await manager.getByRole('button', { name: '关闭角色管理' }).click()
    await backend.settings.update({
      speechStartup: { gptSovits: { resources: { shared: {}, versions: { v5turbo } } } }
    })
    await backend.assets.releaseOwner(owner)
    await backend.settings.set('speech.speed', 0.85)
    await page.keyboard.press('ControlOrMeta+,')
    await dialog.getByRole('button', { name: '语音合成', exact: true }).click()
    expect(await devices.getByRole('button', { name: '自动' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    expect(await turboSpeed.getAttribute('aria-valuenow')).toBe('1')
    await turboSpeed.press('ArrowRight')
    await expect.poll(() => backend.settings.get('speech.v5Speed')).toBe(1.05)
    expect(await backend.settings.get('speech.speed')).toBe(0.85)
    await dialog.getByRole('button', { name: '恢复 V5 Turbo 默认语速' }).click()
    await expect.poll(() => backend.settings.get('speech.v5Speed')).toBe(1)
    expect(await backend.settings.get('speech.speed')).toBe(0.85)
    await dialog.getByRole('button', { name: '关闭设置' }).click()
    await page.getByRole('button', { name: '角色管理', exact: true }).click()
    await manager.locator('button[data-sort-id="anon"]').click()
    await edit.click()
    await voice.getByText('语音模型', { exact: true }).click()
    await voice.getByRole('button', { name: '管理语气' }).click()
    await voice.getByRole('button', { name: '从预设添加' }).click()
    await voice.getByRole('menuitem', { name: '安抚' }).click()
    await voice.getByRole('button', { name: '完成', exact: true }).click()
    await voice.getByRole('button', { name: '返回', exact: true }).click()
    await voice.getByRole('note').waitFor()
    expect(await turbo.isEnabled()).toBe(true)
    expect(await backend.settings.get('v5TurboCharacters')).toEqual([])
    expect(await backend.characters.get('anon')).toEqual(original)
    const deliveries = voice.getByRole('group', { name: '语气参考录音列表' })
    await deliveries.getByRole('button', { name: '安抚' }).click()
    const section = voice.locator('.role-emotions-block').filter({ hasText: '语气参考录音' })
    await section.getByRole('button', { name: '收起' }).click()
    expect(await backend.characters.get('anon')).toEqual(original)
    await deliveries.getByRole('button', { name: '安抚' }).click()
    await section.getByLabel('录音对应文本').fill('大丈夫だよ。')
    await section.getByRole('combobox', { name: '安抚语言' }).click()
    await page.getByRole('option', { name: '日文', exact: true }).click()
    expect(await backend.characters.get('anon')).toEqual(original)
    expect(await section.getByLabel('录音对应文本').inputValue()).toBe('大丈夫だよ。')
    await section.getByRole('button', { name: '移除' }).click()
    await expect
      .poll(
        async () =>
          (await backend.characters.get('anon')).forms[0].inactiveVoice?.deliveries?.comforting
      )
      .toBeUndefined()
    const style = section
    await voice.getByRole('button', { name: '礼貌', exact: true }).click()
    expect(
      await voice
        .locator('details')
        .filter({ hasText: '默认参考录音' })
        .getByLabel('录音对应文本')
        .inputValue()
    ).toBe('こんにちは。')
    await style.getByRole('button', { name: '低声' }).click()
    await style.getByLabel('录音对应文本').fill('あのね。')
    expect(await backend.characters.get('anon')).toEqual(original)
    await voice.getByRole('button', { name: '保存', exact: true }).click()
    await expect
      .poll(
        async () => {
          const form = (await backend.characters.get('anon')).forms[0]
          return form.voice.voiceStyles.polite.deliveries.quiet.text
        },
        { timeout: 8500 }
      )
      .toBe('あのね。')
    await edit.click()
    await voice.getByRole('button', { name: '礼貌', exact: true }).click()
    await style.getByRole('button', { name: '低声' }).click()
    await style.getByRole('button', { name: '移除' }).click()
    await style.getByRole('button', { name: '低声' }).waitFor()
    await voice.getByRole('button', { name: '保存', exact: true }).click()
    await expect
      .poll(async () => {
        const form = (await backend.characters.get('anon')).forms[0]
        return form.voice.voiceStyles.polite.deliveries
      })
      .toEqual({})
    expect(errors).toEqual([])
  } finally {
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}, 60000)
