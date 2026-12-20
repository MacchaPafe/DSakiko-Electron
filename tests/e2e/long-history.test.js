import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { startHttpServer } from '../../src/server/http-server.js'
import { launchRenderer, root } from './electron.js'

function sampleTurn(i, formId) {
  return {
    id: 'turn-' + i,
    input: { kind: 'message', messageId: 'input-' + i },
    meta: { extensions: {} },
    messages: [
      {
        id: 'input-' + i,
        kind: 'user',
        source: { kind: 'manual' },
        content: {
          text: '第' + i + '轮。' + '上次出门时的对话。'.repeat(1 + (i % 5)),
          attachments: []
        },
        extensions: {}
      },
      {
        id: 'reply-' + i,
        kind: 'assistant',
        parts: [
          {
            id: 'part-' + i,
            kind: 'dialogue',
            lines: [
              {
                id: 'line-' + i,
                speakerId: 'sakiko',
                formId,
                text: '放課後、一緒に練習しませんか。'.repeat(1 + (i % 3)),
                translation: '放学后，要一起练习吗？' + i
              }
            ]
          }
        ]
      }
    ]
  }
}

test('长会话按需渲染，浏览旧消息时保留阅读位置', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ds-long-'))
  let backend, server, app
  try {
    backend = await createCoreBackend({
      appDataRoot: join(dir, 'app'),
      resourceLibraryRoot: join(dir, 'lib'),
      cacheRoot: join(dir, 'cache'),
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    const chatId = await backend.conversations.createChat({
      title: '长历史',
      mode: 'single-character',
      characterIds: ['sakiko']
    })
    await backend.conversations.update(chatId, (chat) => {
      for (let i = 0; i < 300; i++)
        chat.turns.push(sampleTurn(i, chat.meta.settings.characters.sakiko.formId))
    })
    server = await startHttpServer(backend, {
      deviceRoot: join(dir, 'device'),
      webRoot: join(root, 'out/web')
    })
    const manage = server.manageDevices
    await manage('configure', {
      enabled: true,
      address: '127.0.0.1',
      single: true,
      confirmed: true,
      alternative: true
    })
    const { invitation } = await manage('invite')
    app = await launchRenderer({ server, directory: dir, rendererUrl: invitation.link })
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(12000)
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      mobile: true,
      deviceScaleFactor: 1
    })
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
    await page.getByText('请在电脑端确认连接。', { exact: true }).waitFor()
    await manage('approve', (await manage('list')).invitation.pending.deviceId)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await btn('展开侧栏').click()
    await page.locator('.home-chat-row > button:first-child').first().click()
    await page.locator('.home-subtitle .subtitle-text').first().waitFor()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const list = page.locator('.history-scroll')
    const open = async () =>
      btn('展开聊天记录').evaluate(
        (button) =>
          new Promise((resolve) => {
            const start = performance.now()
            button.click()
            requestAnimationFrame(() => {
              const scroll = document.querySelector('.history-scroll')
              const height = scroll.scrollHeight
              resolve({
                ms: Math.round(performance.now() - start),
                height,
                messages: scroll.querySelectorAll('.history-message').length,
                nodes: scroll.querySelectorAll('*').length
              })
            })
          })
      )
    const result = await open()
    expect(result.messages).toBeLessThan(40)
    expect(result.nodes).toBeLessThan(1000)
    const row = (id) => list.locator('[data-row-id="' + id + '"]')
    const position = () =>
      list.evaluate((node) => {
        const top = node.getBoundingClientRect().top
        const active = Array.from(node.querySelectorAll('[data-row-id]')).find(
          (item) => item.getBoundingClientRect().bottom > top
        )
        if (!active || active.getBoundingClientRect().top >= node.getBoundingClientRect().bottom)
          return null
        return {
          id: active.dataset.rowId,
          offset: Math.round(active.getBoundingClientRect().top - top)
        }
      })
    await row('line-299').waitFor()
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight * 0.5
    })
    await expect
      .poll(position)
      .toMatchObject({ id: expect.stringMatching(/^(line|input)-1[45]\d$/) })
    const middle = await position()
    const append = (i) =>
      backend.conversations.update(chatId, (chat) => {
        chat.turns.push(sampleTurn(i, chat.meta.settings.characters.sakiko.formId))
      })
    await append(300)
    await btn('新消息').waitFor()
    expect(await position()).toEqual(middle)
    await btn('展开全部记录').click()
    await btn('返回舞台').waitFor()
    await expect.poll(position).toEqual(middle)
    await btn('返回舞台').click()
    await list.waitFor({ state: 'detached' })
    await open()
    await expect.poll(position).toEqual(middle)
    await list.evaluate((el) => {
      el.scrollTop = 0
    })
    await row('input-0').waitFor()
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0)
    await row('input-0').getByRole('button', { name: '你的消息操作' }).click()
    await page.getByRole('menuitem', { name: '编辑消息', exact: true }).click()
    const editor = list.getByRole('textbox', { name: '编辑消息' })
    await editor.fill('保留正在编辑的内容')
    await editor.blur()
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight * 0.75
    })
    await expect
      .poll(position)
      .toMatchObject({ id: expect.stringMatching(/^(line|input)-2[12]\d$/) })
    expect(await editor.inputValue()).toBe('保留正在编辑的内容')
    await btn('回到最新').click()
    await row('line-300').waitFor()
    await append(301)
    await row('line-301').waitFor()
    await expect
      .poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(2)
    await list.evaluate((el) => {
      el.scrollTop = 0
    })
    await editor.press('Escape')
    await editor.waitFor({ state: 'detached' })
    await btn('收起聊天记录').click()
    await list.waitFor({ state: 'detached' })
    await page.evaluate(() =>
      Object.defineProperty(document.documentElement, 'requestFullscreen', {
        value: undefined,
        configurable: true
      })
    )
    await btn('剧情').click()
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 844,
      height: 390,
      mobile: true,
      deviceScaleFactor: 1
    })
    await btn('展开工具栏').click()
    await btn('剧情记录').click()
    const log = page.locator('.story-log-list')
    await log.getByText('放学后，要一起练习吗？299', { exact: true }).waitFor()
    expect(await log.locator('.story-entry').count()).toBeLessThan(40)
    await log.evaluate((el) => {
      el.scrollTop = 0
    })
    await log.getByText('放学后，要一起练习吗？0', { exact: true }).waitFor()
    await btn('关闭剧情记录').click()
    if (await btn('展开工具栏').isVisible()) await btn('展开工具栏').click()
    await btn('退出').click()
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1260,
      height: 800,
      mobile: false,
      deviceScaleFactor: 1
    })
    await page.locator('html:not([data-mobile])').waitFor()
    await btn('展开聊天记录').click()
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight * 0.5
    })
    await expect
      .poll(position)
      .toMatchObject({ id: expect.stringMatching(/^(line|input)-1[45]\d$/) })
    const desktop = await position()
    await btn('收起聊天记录').click()
    await list.waitFor({ state: 'detached' })
    await btn('展开聊天记录').click()
    await expect.poll(position).toEqual(desktop)
    expect(errors).toEqual([])
  } finally {
    await app?.close()
    await server?.close()
    await backend?.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)
