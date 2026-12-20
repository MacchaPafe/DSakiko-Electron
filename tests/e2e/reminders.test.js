import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchElectron, root } from './electron.js'
import { test, expect } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'

test('普通侧栏和剧情浮窗管理同一份提醒，删空后面板仍然可读', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-reminders-ui-'))
  const options = {
    appDataRoot: join(directory, 'app'),
    resourceLibraryRoot: join(directory, 'library'),
    cacheRoot: join(directory, 'cache'),
    builtinDirectory: join(root, 'resources/builtin-characters')
  }
  let app, backend
  try {
    backend = await createCoreBackend({ ...options, scanReminders: false })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    const id = await backend.conversations.createChat({
      mode: 'single-character',
      characterIds: ['sakiko'],
      title: '提醒验收'
    })
    await backend.conversations.setTools(id, { enabled: [] })
    const dueAt = new Date(Date.now() + 86400000).toISOString()
    await backend.conversations.update(id, (chat) => {
      chat.turns.push({
        id: 'history-turn',
        input: { kind: 'message', messageId: 'history-input' },
        meta: { extensions: {} },
        messages: [
          {
            id: 'history-input',
            kind: 'user',
            source: { kind: 'manual' },
            content: { text: '上次出门时的对话。\n\n'.repeat(80), attachments: [] },
            extensions: {}
          }
        ]
      })
      chat.meta.reminders = [
        {
          id: 'umbrella',
          title: '出门带伞',
          instruction: '提醒我出门前带上那把透明的伞。'.repeat(10),
          dueAt,
          state: 'enabled'
        },
        { id: 'legacy', instruction: '带上钥匙', dueAt, state: 'enabled' }
      ]
    })
    await backend.close()
    backend = null
    const env = {
      ...process.env,
      DSAKIKO_DATA_DIR: options.appDataRoot,
      DSAKIKO_RESOURCE_LIBRARY_DIR: options.resourceLibraryRoot,
      DSAKIKO_CACHE_DIR: options.cacheRoot
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    app = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'desktop')],
      env
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.locator('.home-chat-row > button:first-child').click()
    await button('查看提醒（2）').click()
    const historyTab = page.getByRole('tab', { name: '聊天记录' })
    const reminderTab = page.getByRole('tab', { name: /^提醒/ })
    await historyTab.click()
    const historyScroll = page.locator('.history-scroll')
    await historyScroll.evaluate((el) => {
      el.scrollTop = 120
    })
    await expect.poll(() => historyScroll.evaluate((el) => el.scrollTop)).toBe(120)
    await reminderTab.click()
    await historyTab.click()
    expect(await historyScroll.evaluate((el) => el.scrollTop)).toBe(120)
    await reminderTab.click()
    const umbrella = page.getByRole('article').filter({ hasText: '出门带伞' })
    await umbrella.getByText('展开', { exact: true }).click()
    expect(
      await umbrella
        .getByRole('button', { name: '收起', exact: true })
        .getAttribute('aria-expanded')
    ).toBe('true')
    await umbrella.getByText('删除', { exact: true }).click()
    await umbrella.getByText('保留', { exact: true }).click()
    await umbrella.getByText('删除', { exact: true }).click()
    await umbrella.getByText('确认删除', { exact: true }).click()
    await umbrella.waitFor({ state: 'detached' })
    await button('收起提醒').click()
    await button('查看提醒（1）').waitFor()
    await button('展开舞台工具').click()
    await button('进入剧情模式').click()
    await button('展开工具栏').click()
    await button('查看提醒（1）').click()
    const popup = page.getByRole('dialog', { name: '本对话的提醒' })
    await popup.getByText('带上钥匙', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    await button('查看提醒（1）').click()
    await popup.getByText('删除', { exact: true }).click()
    await popup.getByText('确认删除', { exact: true }).click()
    await popup.getByText('当前对话没有待提醒').waitFor()
    expect(await button('查看提醒（1）').count()).toBe(0)
    await button('关闭提醒').click()
    await button('退出').click()
    await button('展开聊天记录').click()
    await page.getByRole('heading', { name: '聊天记录', exact: true }).waitFor()
    expect(await page.getByRole('tab', { name: /^提醒/ }).count()).toBe(0)
  } finally {
    await app?.close()
    await backend?.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 60000)
