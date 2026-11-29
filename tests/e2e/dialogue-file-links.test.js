import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { createUiPreferences } from '../../src/main/ui-preferences.js'
import { launchElectron, root } from './electron.js'

test('聊天文件单击定位，右键菜单提供默认应用和定位操作', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'sakiko-dialogue-file-'))
  const directory = await realpath(temporary)
  const roots = {
    appDataRoot: join(directory, 'app'),
    resourceLibraryRoot: join(directory, 'library'),
    cacheRoot: join(directory, 'cache')
  }
  let backend, desktop
  try {
    backend = await createCoreBackend({
      ...roots,
      builtinDirectory: join(root, 'resources/builtin-characters'),
      scanReminders: false
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    const chatId = await backend.conversations.createChat({
      title: '文件链接验收',
      characterIds: ['sakiko'],
      mode: 'single-character'
    })
    const { chat } = await backend.store.load(chatId)
    const { asset, name, mediaType } = await backend.assets.writeWorkspaceFile(
      chatId,
      '排练摘要.md',
      Buffer.from('排练地点'),
      `chat:${chatId}`
    )
    chat.meta.workspaceFiles = [{ asset, name, mediaType }]
    const workspace = await backend.assets.workspaceDirectory(chatId)
    const summary = join(workspace, name)
    const relative = join(workspace, 'docs', 'note copy.md')
    await mkdir(join(workspace, 'docs'))
    await writeFile(relative, '补充说明')
    const allowed = join(directory, 'allowed')
    const external = join(allowed, '外部摘要.md')
    await mkdir(allowed)
    await writeFile(external, '外部文件')
    await backend.settings.update({ tools: { files: { readableRoots: [allowed] } } })
    chat.turns.push({
      id: 'turn',
      meta: {},
      messages: [
        {
          id: 'reply',
          kind: 'assistant',
          parts: [
            {
              id: 'dialogue',
              kind: 'dialogue',
              lines: [
                {
                  id: 'line',
                  speakerId: 'sakiko',
                  formId: chat.meta.settings.characters.sakiko.formId,
                  text: '「排练摘要.md」已经放在工作区了。',
                  translation:
                    '[补充说明](docs/note%20copy.md) [外部摘要](' +
                    pathToFileURL(external).href +
                    ') [越界](../other.md) [网页](https://example.org/summary)'
                }
              ]
            }
          ]
        }
      ]
    })
    await backend.store.save(chat)
    await createUiPreferences(join(roots.appDataRoot, 'ui-preferences.json')).set('navigation', {
      characterId: 'sakiko',
      chatId,
      tab: 'single-character'
    })
    await backend.close()
    backend = null

    const env = {
      ...process.env,
      DSAKIKO_DATA_DIR: roots.appDataRoot,
      DSAKIKO_RESOURCE_LIBRARY_DIR: roots.resourceLibraryRoot,
      DSAKIKO_CACHE_DIR: roots.cacheRoot
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    desktop = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'desktop')],
      env
    })
    const page = await desktop.firstWindow()
    page.setDefaultTimeout(8000)
    await desktop.evaluate(({ shell, Menu, dialog }) => {
      globalThis.fileOperations = []
      globalThis.fileMenuCount = 0
      shell.showItemInFolder = (path) => globalThis.fileOperations.push(['reveal', path])
      shell.openPath = async (path) => {
        globalThis.fileOperations.push(['open', path])
        return ''
      }
      shell.openExternal = async (url) => globalThis.fileOperations.push(['web', url])
      dialog.showMessageBox = async (_window, options) => {
        globalThis.fileOperations.push(['problem', options.message])
        return { response: 0 }
      }
      Menu.prototype.popup = function () {
        globalThis.fileMenu = this.items
        globalThis.fileMenuCount += 1
      }
    })
    const current = page.getByRole('region', { name: '当前台词' })
    const lastOperation = () => desktop.evaluate(() => globalThis.fileOperations.at(-1))
    async function expectOperation(action, target) {
      await expect.poll(lastOperation).toEqual([action, target])
    }
    await current.getByRole('button', { name, exact: true }).click()
    await expectOperation('reveal', summary)

    await page.getByRole('button', { name: '展开聊天记录' }).click()
    const history = page.locator('.history-panel .history-bubble')
    const file = history.getByRole('button', { name, exact: true })
    await file.click({ button: 'right' })
    const locationLabel =
      {
        darwin: '在 Finder 中显示',
        win32: '在资源管理器中显示'
      }[process.platform] ?? '在文件管理器中显示'
    await expect
      .poll(() => desktop.evaluate(() => globalThis.fileMenu?.map((item) => item.label)))
      .toEqual(['用默认应用打开', locationLabel])
    await desktop.evaluate(() => globalThis.fileMenu[0].click({}))
    await expectOperation('open', summary)

    await file.press('Shift+F10')
    await expect.poll(() => desktop.evaluate(() => globalThis.fileMenuCount)).toBe(2)
    await desktop.evaluate(() => globalThis.fileMenu[1].click({}))
    await expectOperation('reveal', summary)

    await history.getByRole('button', { name: '补充说明' }).click()
    await expectOperation('reveal', relative)
    await history.getByRole('button', { name: '外部摘要' }).click()
    await expectOperation('reveal', external)
    await history.getByRole('button', { name: '越界' }).click()
    await expectOperation('problem', '文件不在对话工作区中。')
    await history.getByRole('link', { name: '网页' }).click()
    await expectOperation('web', 'https://example.org/summary')

    await rm(summary)
    await file.click()
    await expectOperation('problem', '找不到文件，文件可能已被移动或删除。')
  } finally {
    await desktop?.close()
    await backend?.close()
    await rm(temporary, { recursive: true, force: true })
  }
})
