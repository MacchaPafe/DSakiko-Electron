import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import electronExecutable from 'electron'
import { launchElectron, root, visibleWindows, windowArgs } from './electron.js'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'

let application
let directory
let client
afterEach(async () => {
  client?.close()
  await application?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

async function verifyFormVoiceFiles(page, modelFile) {
  await page.getByRole('button', { name: '快速开始', exact: true }).click()
  await page.getByRole('button', { name: '跳过，直接开始', exact: true }).click()
  await page.getByRole('button', { name: '角色管理', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '角色管理' })
  await manager.getByRole('button', { name: '新增角色' }).click()
  await manager.getByLabel('角色名称', { exact: true }).fill('语音文件测试')
  await manager.locator('input[type=file]').setInputFiles({
    name: '介绍.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('逐句选择参考录音。')
  })
  await manager.getByRole('button', { name: '创建角色' }).click()
  const openVoice = async () => {
    await manager.getByRole('button', { name: '自定义语音' }).click()
    await voice.getByText('语音模型', { exact: true }).waitFor()
  }
  const voice = page.getByRole('dialog', { name: '自定义语音' })
  await openVoice()
  const pick = async (label, file) => {
    await application.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, file)
    await voice
      .locator('.role-file')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByRole('button', { name: '选择文件' })
      .click()
    await voice.getByText(file.split(/[\\/]/).pop(), { exact: true }).waitFor()
  }
  await pick('GPT 模型', modelFile)
  await voice.getByRole('button', { name: '保存', exact: true }).click()
  await manager.getByRole('button', { name: '关闭角色管理' }).click()
  await page
    .getByRole('button', { name: '编辑角色：语音文件测试' })
    .or(page.getByRole('button', { name: '确认角色归属：语音文件测试' }))
    .click()
  await openVoice()
  await voice.getByText('model.ckpt', { exact: true }).waitFor()
  const enable = manager.getByRole('switch', { name: '启用语音合成', exact: true })
  await voice.getByRole('note').waitFor()
  const weights = join(directory, 'voice.pth'),
    recording = join(directory, 'reference.wav')
  await writeFile(weights, 'voice')
  await writeFile(recording, Buffer.alloc(44))
  await pick('SoVITS 模型', weights)
  await pick('默认参考录音', recording)
  await voice.getByLabel('录音对应文本').fill('你好。')
  const language = voice.getByRole('combobox', { name: '默认参考语言' })
  await language.click()
  await voice.getByRole('option', { name: '中文', exact: true }).click()
  await voice.getByRole('button', { name: '保存', exact: true }).click()
  await enable.click()
  const role = (await client.characters.list()).find((item) => item.name === '语音文件测试')
  await expect
    .poll(async () => (await client.characters.get(role.id)).forms[0].voice?.defaultReference.text)
    .toBe('你好。')
  await enable.click()
  await expect
    .poll(
      async () => (await client.characters.get(role.id)).forms[0].voice?.defaultReference.language
    )
    .toBe('all_zh')
  await manager.getByRole('button', { name: '关闭角色管理' }).click()
}

test('构建后的 Electron 提供新宿主接口，HTTP 后端可独立于原型页面工作', async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsakiko-host-'))
  const env = {
    ...process.env,
    DSAKIKO_DATA_DIR: join(directory, 'app'),
    DSAKIKO_RESOURCE_LIBRARY_DIR: join(directory, 'library'),
    DSAKIKO_CACHE_DIR: join(directory, 'cache')
  }
  delete env.DSAKIKO_RESOURCE_ROOT
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const launchOptions = {
    args: [root, '--user-data-dir=' + join(directory, 'desktop')],
    env
  }
  if (process.env.DSAKIKO_TEST_EXECUTABLE) {
    launchOptions.executablePath = process.env.DSAKIKO_TEST_EXECUTABLE
    // 指定打包程序时，Playwright 不会自动注入启动协调脚本。
    const loader = fileURLToPath(
      new URL('./lib/server/electron/loader.js', import.meta.resolve('playwright-core'))
    )
    launchOptions.args = ['-r', loader, '--user-data-dir=' + join(directory, 'desktop')]
  }
  application = await launchElectron(launchOptions)
  const page = await application.firstWindow()
  page.setDefaultTimeout(20000)
  await application.evaluate(({ app, BrowserWindow }) => {
    globalThis.secondInstanceCount = 0
    app.on('second-instance', () => {
      globalThis.secondInstanceCount += 1
    })
    const window = BrowserWindow.getAllWindows()[0]
    window.hide()
  })
  const secondArgs = launchOptions.executablePath ? [] : [root]
  secondArgs.push('--user-data-dir=' + join(directory, 'desktop'))
  // Windows 上 Playwright 的被监控进程是 cmd.exe，第二实例需要直接启动 Electron。
  const second = spawn(launchOptions.executablePath ?? electronExecutable, windowArgs(secondArgs), {
    env,
    stdio: 'ignore'
  })
  const secondExit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill()
      reject(new Error('第二实例没有退出'))
    }, 10000)
    second.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    second.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
  expect(secondExit).toBe(0)
  await expect
    .poll(() =>
      application.evaluate(({ BrowserWindow }, native) => {
        const window = BrowserWindow.getAllWindows()[0]
        // 后台核对单实例路由是否请求显示并聚焦。只有前台模式能验收原生窗口的可见性。
        return {
          received: globalThis.secondInstanceCount,
          restored: native ? window.isVisible() : window.testWakeRequested()
        }
      }, visibleWindows)
    )
    .toEqual({ received: 1, restored: true })

  // 旧页面仍可能报告缺少原型桥；此测试只验收真实 preload、IPC 和业务传输，不冒充页面验收。
  await page.waitForFunction(() => Boolean(window.dsakikoHost))
  const dragRegion = page.locator('.window-drag-region')
  if (process.platform === 'darwin' || process.platform === 'win32') {
    await dragRegion.waitFor()
    const region = await dragRegion.boundingBox()
    const { available, viewportWidth, backdrop } = await page.evaluate(() => {
      const appWindow = document.querySelector('.app-window')
      const style = getComputedStyle(appWindow, '::after')
      return {
        available: navigator.windowControlsOverlay.getTitlebarAreaRect().toJSON(),
        viewportWidth: window.innerWidth,
        backdrop: {
          content: style.content,
          left: parseFloat(style.left),
          width: parseFloat(style.width),
          height: parseFloat(style.height),
          radius: parseFloat(style.borderBottomLeftRadius),
          pointerEvents: style.pointerEvents
        }
      }
    })
    if (process.platform === 'darwin') {
      expect(available.x).toBeGreaterThan(0)
      expect(backdrop.content).toBe('none')
      expect(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].getBackgroundColor()
        )
      ).toBe('#292939')
    } else {
      expect(available.right).toBeLessThan(viewportWidth)
      expect(backdrop.left).toBe(available.right)
      expect(backdrop.width).toBe(viewportWidth - available.right)
      expect(backdrop.height).toBe(available.height)
      expect(backdrop.radius).toBeGreaterThan(0)
      expect(backdrop.pointerEvents).toBe('none')
    }
    expect(region.x).toBeGreaterThanOrEqual(available.x)
    expect(region.x + region.width).toBeLessThanOrEqual(available.right)
    expect(region.height).toBe(available.height)
    if (visibleWindows && process.platform === 'darwin') {
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.openDevTools({ mode: 'right' })
      )
      try {
        await page.waitForFunction((width) => window.innerWidth < width, viewportWidth)
        const docked = await dragRegion.evaluate((element) => ({
          region: element.getBoundingClientRect().toJSON(),
          viewportWidth: window.innerWidth
        }))
        expect(docked.region.x).toBe(region.x)
        expect(docked.region.right).toBe(docked.viewportWidth)
      } finally {
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].webContents.closeDevTools()
        )
        await page.waitForFunction((width) => window.innerWidth === width, viewportWidth)
      }
    }
    if (visibleWindows && process.platform === 'win32') {
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setFullScreen(true)
      )
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('.app-window'), '::after').content === 'none'
      )
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setFullScreen(false)
      )
      await dragRegion.waitFor()
    }
  } else {
    await dragRegion.waitFor({ state: 'hidden' })
  }
  const bootstrap = await page.evaluate(async () => ({
    connection: await window.dsakikoHost.getBackendConnection(),
    runtime: await window.dsakikoHost.getRuntimeInfo(),
    methods: Object.keys(window.dsakikoHost),
    nodeVisible: typeof window.require !== 'undefined'
  }))
  expect(bootstrap.methods.sort()).toEqual([
    'androidDownloads',
    'appUpdate',
    'chatGPTAccount',
    'cleanStorage',
    'copyFeedbackId',
    'dialogueFile',
    'dismissFeedback',
    'exportFeedback',
    'getBackendConnection',
    'getBackgroundSettings',
    'getCharacterStorageUsage',
    'getFeedbackNotices',
    'getRuntimeInfo',
    'getStorageOverview',
    'getUiPreferences',
    'getWindowCloseBehavior',
    'getWindowVisibility',
    'importAttachment',
    'importFiles',
    'importOutfitDirectory',
    'manageDevices',
    'onAppUpdate',
    'onFeedbackChange',
    'onOpenDevices',
    'onPrepareRelease',
    'onWindowVisibility',
    'openFeedbackFolder',
    'openProviderKeyPage',
    'openStorageFolder',
    'openWebSource',
    'previewStorageCleanup',
    'reloadPage',
    'reportFrontendError',
    'restartApplication',
    'saveChatArchive',
    'saveDiagnosticJson',
    'selectLegacyDirectory',
    'selectVertexAccount',
    'setBackgroundSetting',
    'setUiPreference',
    'setWindowCloseBehavior',
    'takeWindowSession'
  ])
  expect(
    await page.evaluate(() => window.dsakikoHost.chatGPTAccount('access', 'test'))
  ).toMatchObject({ problem: { code: 'invalid_input' } })
  expect(bootstrap.nodeVisible).toBe(false)
  expect(bootstrap.runtime.platform).toBe(process.platform)
  expect(bootstrap.connection.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  client = createBackendClient(bootstrap.connection)
  expect(await client.notices.list()).toMatchObject({
    runtimeId: expect.any(String),
    revision: 0,
    notices: []
  })
  const settings = await client.settings.get()
  expect(settings).not.toHaveProperty('playback')
  const saved = await client.settings.set('display.theme', 'dark', {
    expectedRevision: settings.revision
  })
  expect(saved.revision).toBe(settings.revision + 1)
  // 从真正的 renderer 发起请求，额外验证 file:// 来源白名单与页面 CSP。
  const visible = await page.evaluate(async () => {
    const { baseUrl, token } = await window.dsakikoHost.getBackendConnection()
    const response = await fetch(baseUrl + '/api/v1/call/settings/get', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ args: [] })
    })
    return response.json()
  })
  expect(visible.value.display.theme).toBe('dark')
  for (const purpose of ['chat-image', 'audio']) {
    const { draftId } = await client.assets.createDraft()
    const imported = await client.assets.upload({
      draftId,
      name: purpose,
      mediaType: 'application/octet-stream',
      base64: Buffer.from(purpose).toString('base64'),
      purpose
    })
    const folder =
      purpose === 'chat-image'
        ? join(directory, 'app/assets/files')
        : join(directory, 'library/audio')
    expect(await readFile(join(folder, imported.asset.id), 'utf8')).toBe(purpose)
    await client.assets.discardDraft(draftId)
    expect((await client.assets.collectUnused({ resources: [imported.asset] })).deleted).toEqual([
      imported.asset
    ])
  }
  const modelFile = join(directory, 'model.ckpt')
  await writeFile(modelFile, 'model')
  await application.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, modelFile)
  const imported = await page.evaluate(() => window.dsakikoHost.importFiles({ purpose: 'model' }))
  expect(await readFile(join(directory, 'library/models', imported[0].asset.id), 'utf8')).toBe(
    'model'
  )
  await verifyFormVoiceFiles(page, modelFile)
  if (process.platform === 'win32') {
    const stage = await page.locator('.home-stage').boundingBox()
    const { right, viewportWidth, viewportHeight } = await page.evaluate(() => ({
      right: navigator.windowControlsOverlay.getTitlebarAreaRect().right,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    }))
    expect(stage.y).toBe(0)
    expect(stage.height).toBe(viewportHeight)
    expect(stage.x + stage.width).toBe(viewportWidth)
    expect(right).toBeGreaterThan(stage.x)
  }
  const archivePath = join(directory, '跨端归档.dsakiko-chat.zip')
  await application.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, archivePath)
  const sourceId = await client.conversations.createChat({
    title: '归档验收',
    characterIds: ['sakiko'],
    mode: 'single-character'
  })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const settingsDialog = page.getByRole('dialog', { name: '设置' })
  await settingsDialog.getByRole('button', { name: '应用', exact: true }).click()
  for (const name of ['界面主题', '全局回复语言']) {
    const buttons = settingsDialog.getByRole('group', { name }).getByRole('button')
    await buttons.first().waitFor()
    const wrapped = await buttons.evaluateAll((items) =>
      items
        .filter((item) => {
          const range = document.createRange()
          range.selectNodeContents(item)
          return range.getClientRects().length > 1
        })
        .map((item) => item.textContent)
    )
    expect(wrapped).toEqual([])
  }
  const mirrors = settingsDialog.getByRole('region', { name: '下载镜像', exact: true })
  await mirrors.getByRole('heading', { name: '下载镜像', exact: true }).waitFor()
  const cards = mirrors.getByRole('article')
  expect(await cards.count()).toBe(2)
  await cards.last().getByRole('switch', { name: '启动时继续语音资源下载' }).waitFor()
  const mirrorPreset = cards.first().getByRole('switch', { name: '使用国内镜像下载' })
  await expect.poll(() => mirrorPreset.getAttribute('aria-checked')).toBe('true')
  await settingsDialog.getByRole('tab', { name: '详细', exact: true }).click()
  const updateMirror = settingsDialog
    .getByRole('group', { name: '程序更新下载来源' })
    .getByRole('button', { name: 'GitHub', exact: true })
  await updateMirror.click()
  await expect.poll(() => updateMirror.getAttribute('aria-pressed')).toBe('true')
  await settingsDialog.getByRole('tab', { name: '简略', exact: true }).click()
  await expect.poll(() => mirrorPreset.getAttribute('data-mixed')).toBe('true')
  expect((await client.settings.get()).downloads.update).toBe('github')
  await mirrorPreset.click()
  await expect.poll(() => mirrorPreset.getAttribute('aria-checked')).toBe('true')
  await expect.poll(() => mirrorPreset.getAttribute('data-mixed')).toBeNull()
  await settingsDialog.getByRole('button', { name: '对话导入 / 导出', exact: true }).click()
  await settingsDialog.getByRole('checkbox', { name: '归档验收', exact: true }).check()
  await settingsDialog.getByRole('button', { name: '导出所选 1 个对话…' }).click()
  await settingsDialog.getByText('已导出 1 个对话。', { exact: true }).waitFor()
  expect((await readFile(archivePath)).subarray(0, 2).toString()).toBe('PK')
  await settingsDialog.getByRole('tab', { name: '导入对话', exact: true }).click()
  await settingsDialog.getByRole('button', { name: '导入对话…' }).click()
  await settingsDialog.getByText('已导入 1 个对话。', { exact: true }).waitFor()
  const copies = (await client.conversations.listChats()).filter(
    (chat) => chat.title === '归档验收'
  )
  expect(copies).toHaveLength(2)
  expect(copies.find((chat) => chat.id !== sourceId)).toBeDefined()
  const sessionData = await application.evaluate(({ app }) => app.getPath('sessionData'))
  expect(sessionData).toBe(join(directory, 'cache/chromium'))
  await application.close()
  application = null
  await expect(
    fetch(bootstrap.connection.baseUrl + '/api/v1/call/settings/get', {
      method: 'POST',
      signal: AbortSignal.timeout(1000)
    })
  ).rejects.toThrow()
}, 60000)
