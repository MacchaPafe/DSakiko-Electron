import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { launchElectron, root } from './electron.js'

test('故障卡在设置模态内可操作，导出包能按编号反馈，渲染进程退出也可导出后恢复', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsakiko-log-ui-'))
  const paths = {
    appDataRoot: join(directory, 'data'),
    resourceLibraryRoot: join(directory, 'library'),
    cacheRoot: join(directory, 'cache')
  }
  let desktop
  try {
    const backend = await createCoreBackend({ ...paths, scanReminders: false })
    try {
      await backend.onboarding.begin({ path: 'quick' })
      await backend.onboarding.finish()
    } finally {
      await backend.close()
    }
    const env = {
      ...process.env,
      DSAKIKO_DATA_DIR: paths.appDataRoot,
      DSAKIKO_CACHE_DIR: paths.cacheRoot,
      DSAKIKO_RESOURCE_LIBRARY_DIR: paths.resourceLibraryRoot
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    desktop = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'electron')],
      env
    })
    const page = await desktop.firstWindow()
    page.setDefaultTimeout(10000)
    const file = join(directory, 'feedback.zip')
    const crashFile = join(directory, 'crash.zip')
    await desktop.evaluate(
      ({ dialog, clipboard }, [file, crashFile]) => {
        clipboard.writeText = (id) => {
          globalThis.copiedFeedbackId = id
        }
        let crashDialogs = 0
        dialog.showMessageBox = async (...args) => {
          const content = args.at(-1)
          if (content.message === '应用窗口无法显示')
            return { response: ++crashDialogs === 1 ? 1 : 0 }
          return { response: content.defaultId, checkboxChecked: content.checkboxChecked }
        }
        dialog.showSaveDialog = async () => ({
          filePath: crashDialogs ? crashFile : file,
          canceled: false
        })
      },
      [file, crashFile]
    )
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('button', { name: '应用', exact: true }).click()
    await settings.getByRole('button', { name: '打开日志文件夹' }).waitFor()
    await page.evaluate(() => {
      const logged = new TypeError('PRIVATE_CONSOLE_TEST')
      logged.stack += '\n    at originalSite (file:///private-folder/console-source.js:71:9)'
      console.error('控制台异常', logged.stack)
      window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('PRIVATE_CHAT_TEST') }))
    })
    const card = settings.getByRole('complementary', { name: '故障反馈' })
    const id = await card.locator('code').innerText()
    expect(id).toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}$/)
    await card.getByRole('button', { name: '复制编号' }).click()
    await card.getByText('已复制错误编号').waitFor()
    expect(await desktop.evaluate(() => globalThis.copiedFeedbackId)).toBe(id)
    await card.getByRole('button', { name: '导出日志' }).click()
    await card.getByText('反馈日志已保存', { exact: true }).waitFor()
    const files = unzipSync(await readFile(file))
    expect(JSON.parse(strFromU8(files['manifest.json']))).toMatchObject({ errorId: id, rawSpeech: true })
    expect(strFromU8(files['application.jsonl'])).toContain(id)
    const records = strFromU8(files['application.jsonl'])
    expect(records).not.toMatch(/PRIVATE_CHAT_TEST|PRIVATE_CONSOLE_TEST|private-folder/)
    expect(records).toContain('originalSite console-source.js:71:9')
    await card.getByRole('button', { name: '关闭提示' }).click()
    await card.waitFor({ state: 'detached' })
    await settings.getByRole('button', { name: '导出日志' }).click()
    await settings.getByText('反馈日志已保存。', { exact: true }).waitFor()
    await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()
    )
    await expect
      .poll(
        async () => {
          try {
            return JSON.parse(strFromU8(unzipSync(await readFile(crashFile))['manifest.json']))
              .errorId
          } catch {
            return null
          }
        },
        { timeout: 10000 }
      )
      .toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}$/)
    await expect
      .poll(
        () =>
          desktop
            .evaluate(({ BrowserWindow }) => {
              const contents = BrowserWindow.getAllWindows()[0].webContents
              return (
                !contents.isCrashed() &&
                !contents.isLoading() &&
                contents.executeJavaScript(
                  'Boolean(document.querySelector("main[aria-label=数字小祥主页]"))'
                )
              )
            })
            .catch(() => false),
        { timeout: 10000 }
      )
      .toBe(true)
  } finally {
    await desktop?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
