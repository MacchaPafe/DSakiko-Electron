import { installFeedback } from './feedback-host.js'
import { loggedOperation, logEvent, logFault } from '../backend/core/operation-log.js'
import { installSingleInstance } from './single-instance.js'
import { app, dialog, ipcMain, Menu, nativeTheme, net, session, shell, Tray } from 'electron'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { problem, readJson, requireValue } from '../backend/core/support.js'
import { randomUUID } from 'node:crypto'
import { join, dirname } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { open, copyFile, rename, rm, writeFile } from 'node:fs/promises'
import { resolveDataDirectories, validateDataDirectories } from './data-directories.js'
import { handleDialogueFile } from './dialogue-file-links.js'
import { IMPORT_PURPOSES, MAX_UPLOAD_BYTES } from '../shared/contracts/assets.js'
import { MAX_DIAGNOSTIC_EXPORT_BYTES } from '../shared/contracts/diagnostics.js'
import { providerPresets } from '../shared/contracts/llm-providers.js'
import { createCoreBackend } from '../backend/create-core-backend.js'
import { startHttpServer } from '../server/http-server.js'
import { SpeechProcess } from './processes/speech-process.js'
import { createMainWindow } from './windows/main-window.js'
import { createBackground } from './windows/background.js'
import { createStatusMenu } from './windows/status-menu.js'
import { installWindowCloseBehavior } from './windows/close-behavior.js'
import { createUiPreferences } from './ui-preferences.js'
import { resolveApplicationBundlePath, StorageSpace } from './storage-space.js'
import { androidDownloads } from './updates/android-downloads.js'
import { createUpdateController } from './updates/controller.js'

Error.stackTraceLimit = 50

let mainWindow = null
let backend = null
let transport = null
let speechProcess = null
let quitting = false
let restartRequested = false
let cleanupFinished = false
let updates = null
let directories
let feedback
let uiPreferences
let background
const instance = installSingleInstance(app, () => background.restore())

/** IPC 是宿主权限入口，只信任当前主窗口顶层页面，不能接受子 frame 借用权限。 */
function checkSender(event) {
  requireValue(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame,
    'unauthorized'
  )
}
function handleHost(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    checkSender(event)
    const trace = /^host:(import|save|clean|set-)/.test(channel)
    return loggedOperation('main', channel.slice(5), () => handler(...args), { trace })
  })
}
/** 先装配业务和本机传输，再创建窗口；后端不依赖 React 是否加载成功。 */
async function startApplication() {
  app.setName('D_Sakiko')
  // 开发启动使用 Electron 自身的应用包，需单独设置 Dock 图标。
  // 正式包保留 Assets.car 的系统外观选择，不用静态 PNG 覆盖它。
  if (process.platform === 'darwin' && !app.isPackaged)
    app.dock.setIcon(join(app.getAppPath(), 'build/macos-icon/Dock.png'))
  const pythonRoot = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'python')
  const resourcesRoot = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources')
  const builtinConnection = await readJson(join(resourcesRoot, 'builtin-connection.json'))
  const developmentAsr = join(app.getAppPath(), '.local/models/whisper-small')
  const localSpeechExecutable = app.isPackaged ? undefined : process.env.DSAKIKO_PYTHON || undefined
  speechProcess = new SpeechProcess(
    pythonRoot,
    directories.cacheRoot,
    async () => {
      const runtime = localSpeechExecutable ? null : await backend.setup.acquireRuntime('gsv')
      let startup
      try {
        startup = await backend.speechResources.acquire({ allArchitectures: true })
      } catch (error) {
        await runtime?.releaseResources()
        throw error
      }
      return {
        ...startup,
        runtimeEnvironment: runtime?.environment ?? {},
        managedRuntime: !!runtime,
        bindResources: async (pid, group) => {
          await startup.bindResources(pid, group)
          await runtime?.bindResources(pid, group)
        },
        releaseResources: async (pid) => {
          await startup.releaseResources(pid)
          await runtime?.releaseResources(pid)
        },
        hostProbe: transport.healthProbe,
        pythonExecutable: runtime?.pythonExecutable ?? localSpeechExecutable,
        assetsRoot: directories.resourceLibraryRoot,
        maxConcurrent: startup.maxConcurrentInferences,
        maxResident: startup.maxResidentModels
      }
    },
    feedback.speech
  )
  backend = await createCoreBackend({
    ...directories,
    repeatLongDialogueMotion: process.env.DSAKIKO_REPEAT_LONG_DIALOGUE_MOTION !== '0',
    setupOptions: {
      catalogDirectory: join(resourcesRoot, 'setup'),
      managedSpeech: !localSpeechExecutable,
      localSpeechExecutable
    },
    builtinDirectory: join(resourcesRoot, 'builtin-characters'),
    builtinConnection,
    recognitionModelDirectory: app.isPackaged
      ? undefined
      : process.env.DSAKIKO_ASR_MODEL ||
        (existsSync(join(developmentAsr, 'onnx/encoder_model_quantized.onnx'))
          ? developmentAsr
          : undefined),
    recognitionDependencyEntry: app.isPackaged
      ? undefined
      : createRequire(import.meta.url)
          .resolve('@huggingface/transformers')
          .replace(/\.cjs$/, '.mjs'),
    recognitionWorkerPath: join(app.getAppPath(), 'out/main/recognition-worker.js'),
    connectSpeech: (options) => speechProcess.connect(options),
    restartSpeech: () => speechProcess.restart(),
    templateDirectory: join(app.getAppPath(), 'out/main/prompts')
  })
  // Electron 的 file 页面 fetch 来源为 null，跨域 Image 纹理来源为 file://。
  // 两者仍需业务凭据或短期资源票据，不向任意网页开放本机后端。
  const origins = ['null', 'file://']
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    origins.push(new URL(process.env.ELECTRON_RENDERER_URL).origin)
  transport = await startHttpServer(backend, {
    origins,
    webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
    deviceRoot: join(directories.appDataRoot, 'devices'),
    onDeviceError: (error) =>
      logFault(error, { source: 'main', operation: 'devices.start', notify: true })
  })
  handleHost('host:android-downloads', () => androidDownloads((url, init) => net.fetch(url, init)))
  handleHost('host:devices', (action, id) => {
    requireValue(transport.manageDevices, 'device_service_unavailable', '设备连接服务不可用。')
    // 即使页面还没收到隐藏通知，也不能由后台窗口继续为附近配对续期。
    if (action === 'watchNearby' && (!mainWindow.isVisible() || mainWindow.isMinimized()))
      return transport.manageDevices('leaveNearby')
    return transport.manageDevices(action, id)
  })
  uiPreferences = createUiPreferences(join(directories.appDataRoot, 'ui-preferences.json'))
  handleHost('host:reload-page', async () => {
    const window = mainWindow
    await uiPreferences.flush()
    requireValue(!quitting && window === mainWindow && !window.isDestroyed(), 'window_unavailable')
    // 页面自身发起的刷新会被导航保护拦截。仅允许宿主重载当前窗口，不接受目标地址。
    window.webContents.reload()
  })
  handleHost('host:restart-application', async () => {
    if (quitting || restartRequested) return
    await uiPreferences.flush()
    if (quitting || restartRequested) return
    restartRequested = true
    setImmediate(() => app.quit())
  })
  handleHost('host:get-ui-preferences', () => {
    return uiPreferences.get()
  })
  handleHost('host:set-ui-preference', async (key, value) => {
    await uiPreferences.set(key, value)
    if (key === 'theme') nativeTheme.themeSource = value
  })
  handleHost('host:backend-connection', () => {
    return { baseUrl: transport.baseUrl, token: transport.token }
  })
  const accountActions = {
    list: () => backend.settings.accounts.list(),
    discover: () => backend.settings.accounts.discover(),
    login: (id) => backend.settings.accounts.login(id, (url) => shell.openExternal(url)),
    cancel: () => backend.settings.accounts.cancel(),
    models: (id) => backend.settings.accounts.models(id),
    logout: (id) => backend.settings.accounts.logout(id)
  }
  handleHost('host:chatgpt-account', async (action, id) => {
    try {
      requireValue(Object.hasOwn(accountActions, action), 'invalid_input')
      return { result: await accountActions[action](id) }
    } catch (error) {
      return { problem: problem(error, { notify: true }) }
    }
  })
  handleHost('host:select-vertex-account', async () => {
    try {
      const choice = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        title: '选择服务账号 JSON',
        filters: [{ name: '服务账号 JSON', extensions: ['json'] }]
      })
      if (choice.canceled) return { result: null }
      const file = await open(choice.filePaths[0], 'r')
      try {
        const info = await file.stat()
        requireValue(
          info.isFile() && info.size <= 65536,
          'invalid_vertex_key',
          '请选择服务账号 JSON 文件。'
        )
        let data
        try {
          data = JSON.parse(await file.readFile('utf8'))
        } catch {
          requireValue(false, 'invalid_vertex_key', '无法读取服务账号 JSON。')
        }
        return { result: backend.settings.vertexDrafts.stage(data) }
      } finally {
        await file.close()
      }
    } catch (error) {
      return { problem: problem(error, { notify: true }) }
    }
  })
  handleHost('host:select-legacy-directory', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: '选择 Python 旧版本文件夹'
    })
    if (result.canceled || !result.filePaths[0]) return null
    return backend.setup.grantLegacySource(result.filePaths[0])
  })
  handleHost('host:import-outfit-directory', async (target) => {
    try {
      await backend.outfits.target(target)
      const selection = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory'],
        title: '选择包含一个 Live2D 模型入口的文件夹'
      })
      if (selection.canceled || !selection.filePaths[0]) return null
      return { result: await backend.outfits.importDirectory(target, selection.filePaths[0]) }
    } catch (error) {
      return { problem: problem(error, { notify: true }) }
    }
  })
  handleHost('host:runtime-info', () => {
    return { platform: process.platform, appVersion: app.getVersion() }
  })
  handleHost('host:import-attachment', async (input) => {
    requireValue(
      typeof input.draftId === 'string' &&
        input.bytes instanceof Uint8Array &&
        input.bytes.byteLength <= MAX_UPLOAD_BYTES,
      'unsupported_work_file'
    )
    return backend.imports.importAsset(
      {
        kind: 'bytes',
        bytes: Buffer.from(input.bytes),
        name: input.name,
        mediaType: input.mediaType
      },
      'attachment',
      input.draftId
    )
  })
  handleHost('host:save-chat-archive', async (asset) => {
    const info = await backend.assets.inspect(asset)
    requireValue(info.purpose === 'archive', 'invalid_asset_purpose')
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: '导出对话',
      defaultPath: '对话.dsakiko-chat.zip',
      filters: [{ name: '对话归档', extensions: ['zip'] }]
    })
    if (choice.canceled || !choice.filePath) return false
    const temporary = join(dirname(choice.filePath), '.dsakiko-' + randomUUID() + '.tmp')
    try {
      await copyFile(await backend.assets.localPath(asset), temporary)
      await rename(temporary, choice.filePath)
      return true
    } finally {
      await rm(temporary, { force: true })
    }
  })
  handleHost('host:save-diagnostic-json', async (input) => {
    requireValue(
      input &&
        typeof input.filename === 'string' &&
        typeof input.content === 'string' &&
        Buffer.byteLength(input.content, 'utf8') <= MAX_DIAGNOSTIC_EXPORT_BYTES,
      'invalid_diagnostic_export'
    )
    const safeName = input.filename.replace(/[^\w.-]/g, '_') || 'diagnostic-snapshot.json'
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: '导出诊断快照',
      defaultPath: safeName.endsWith('.json') ? safeName : `${safeName}.json`,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    })
    if (choice.canceled || !choice.filePath) return false
    const temporary = join(dirname(choice.filePath), '.dsakiko-diag-' + randomUUID() + '.tmp')
    try {
      await writeFile(temporary, input.content, 'utf8')
      await rename(temporary, choice.filePath)
      return true
    } finally {
      await rm(temporary, { force: true })
    }
  })
  handleHost('host:import-files', async (options) => {
    requireValue(options && IMPORT_PURPOSES.includes(options.purpose), 'invalid_asset_purpose')
    requireValue(
      !options.directory || ['model', 'live2d'].includes(options.purpose),
      'invalid_asset_purpose'
    )
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入本地资源',
      properties: options.single
        ? ['openFile']
        : [options.directory ? 'openDirectory' : 'openFile', 'multiSelections'],
      filters:
        !options.directory && Array.isArray(options.extensions)
          ? [
              {
                name: '可选文件',
                extensions: options.extensions.filter((item) => /^[a-z0-9]+$/.test(item))
              }
            ]
          : undefined
    })
    if (result.canceled) return []
    const imported = []
    for (const path of result.filePaths)
      imported.push(
        await backend.imports.importAsset(
          {
            kind: options.directory ? 'local-directory' : 'local-file',
            path,
            entry: options.entry
          },
          options.purpose,
          options.draftId ?? null
        )
      )
    return imported
  })
  // 在创建原生窗口之前确定配色，避免深色启动时窗口和网页之间闪白。
  const preferences = await uiPreferences.get().catch(() => ({}))
  nativeTheme.themeSource = preferences.theme ?? 'system'
  handleHost('host:open-web-source', (href) => {
    const url = new URL(href)
    requireValue(
      ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password,
      'invalid_web_url'
    )
    return shell.openExternal(url.href)
  })
  handleHost('host:dialogue-file', (request) => {
    return handleDialogueFile({ backend, shell, Menu, dialog, window: mainWindow }, request)
  })
  handleHost('host:open-provider-key-page', (provider) => {
    const page = providerPresets.find((preset) => preset.id === provider)?.keyPage
    requireValue(page, 'unsupported_provider')
    return shell.openExternal(page)
  })
  const storage = new StorageSpace({
    directories,
    backend,
    session: session.defaultSession,
    applicationBundle: resolveApplicationBundlePath({
      isPackaged: app.isPackaged,
      platform: process.platform,
      execPath: process.execPath,
      resourcesPath: process.resourcesPath,
      env: process.env
    })
  })
  handleHost('host:storage-overview', () => {
    return storage.overview()
  })
  handleHost('host:storage-character-usage', () => {
    return storage.characterUsage()
  })
  handleHost('host:preview-storage-cleanup', () => {
    return storage.preview()
  })
  handleHost('host:clean-storage', (ids) => {
    return storage.clean(ids)
  })
  handleHost('host:open-storage-folder', async (id) => {
    requireValue(Object.hasOwn(directories, id), 'invalid_data_root')
    const error = await shell.openPath(directories[id])
    requireValue(!error, 'folder_unavailable', '无法打开文件夹，请确认该位置可用。')
  })
  const closeBehavior = installWindowCloseBehavior({
    app,
    hide: (window) => background.hide(window),
    dialog,
    settings: backend.settings,
    platform: process.platform,
    isQuitting: () => quitting
  })
  background = createBackground({
    app,
    platform: process.platform,
    getWindow: () => mainWindow,
    createWindow: (bounds) => openWindow(bounds, closeBehavior),
    createTray: (restore) =>
      createStatusMenu({
        app,
        Menu,
        Tray,
        restore,
        platform: process.platform,
        icon: join(
          resourcesRoot,
          process.platform === 'darwin' ? 'statusTemplate.png' : 'icon.png'
        ),
        status: transport.deviceStatus
      }),
    preferences: preferences.background,
    save: (value) => uiPreferences.set('background', value),
    isQuitting: () => quitting
  })
  handleHost('host:background-settings', () => background.read())
  handleHost('host:set-background', (key, value) => background.set(key, value))
  handleHost('host:take-window-session', () => background.takeSession())
  ipcMain.on('host:release-window', (event, request, entries) => {
    // 迟到的答复可能已经来自上一扇窗口。
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame
    )
      background.release(mainWindow, request, entries)
  })
  handleHost('host:get-window-close-behavior', () => {
    return closeBehavior.getBehavior()
  })
  handleHost('host:set-window-close-behavior', (behavior) => {
    return closeBehavior.setBehavior(behavior)
  })
  handleHost('host:get-window-visibility', () => {
    return mainWindow.isVisible() && !mainWindow.isMinimized()
  })
  updates = createUpdateController({
    app,
    settings: backend.settings,
    config: import.meta.env.DSAKIKO_UPDATE_CONFIG,
    notify: (snapshot) => {
      if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send('host:update-state', snapshot)
    },
    quit: () => app.quit()
  })
  handleHost('host:app-update', async (action) => {
    try {
      if (action === 'check') await updates.check(true)
      else if (action === 'install') await updates.install()
      else requireValue(action === 'state', 'invalid_input')
      return { result: updates.snapshot() }
    } catch (error) {
      return { problem: problem(error, { notify: true }) }
    }
  })
  void updates
    .start()
    .catch((error) => logFault(error, { source: 'main', operation: 'updates.start', notify: true }))
  const forceWindow = process.argv.includes('--show')
  const forceBackground = process.argv.includes('--background')
  let startup
  if (forceBackground) startup = true
  if (forceWindow) startup = false
  background.start(startup)
  instance.ready()
  void warmupSpeech().catch((error) =>
    logFault(error, { source: 'main', operation: 'speech.warmup' })
  )
}

async function warmupSpeech() {
  if (await backend.setup.gsvReady()) {
    const enabled = await backend.settings.get('speechStartup.warmupOnStartup')
    if (enabled && !quitting) await backend.speech.warmup()
  }
}

// 只有窗口私有的监听随界面重建。后端、传输、更新器、IPC 注册和语音预热均只初始化一次。
let previewPrepared = false
function openWindow(bounds, closeBehavior) {
  const window = createMainWindow(bounds)
  mainWindow = window
  closeBehavior.attach(window)
  window.once('closed', () => {
    if (window === mainWindow) mainWindow = null
  })
  if (!previewPrepared) {
    previewPrepared = true
    void backend.onboarding
      .prepareStartupPreview()
      .catch((error) => backend.assets.reportMaintenance(error))
  }
  const loadPage = () => {
    if (quitting || window !== mainWindow || window.isDestroyed()) return Promise.resolve()
    return !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? window.loadURL(process.env.ELECTRON_RENDERER_URL)
      : window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))
  }
  const recover = (operation, fields, error) => {
    if (!quitting && window === mainWindow && !window.isDestroyed())
      void feedback
        .recover(operation, fields, loadPage, error)
        .catch((error) => logFault(error, { source: 'main', operation: 'window.recovery' }))
  }
  window.webContents.on('render-process-gone', (_event, details) =>
    recover('window.crash', { reason: details.reason, exitCode: details.exitCode })
  )
  window.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (mainFrame && code !== -3) recover('window.load', { code })
  })
  window.webContents.on('console-message', ({ level, sourceId, lineNumber, message }) => {
    if (level !== 'warning' && level !== 'error') return
    // Chromium、React 和第三方库可能把正文打印到控制台，只采集代码位置与级别。
    const error = {
      name: 'ConsoleMessage',
      stack: message?.includes('\n    at ')
        ? message
        : '\n    at ' + sourceId + ':' + lineNumber + ':0'
    }
    logFault(error, {
      source: 'renderer',
      operation: 'renderer.console',
      level: level === 'warning' ? 'WARN' : 'ERROR'
    })
  })
  window.webContents.on('preload-error', (_event, _path, error) =>
    recover('window.preload', {}, error)
  )
  window.webContents.on('did-finish-load', () =>
    logEvent('main', 'ready', { operation: 'window.load' })
  )
  void loadPage().catch((error) => {
    if (error.code !== 'ERR_ABORTED') recover('window.load', {}, error)
  })
  return window
}
// 最后一扇桌面窗口按需释放后，应用仍需为已连接设备提供服务。
app.on('window-all-closed', () => {
  if (!quitting && !background) app.quit()
})
// 语音先拒绝新任务并完成音频交接；此时保留心跳，避免 Python 抢先清理输出。
app.on('before-quit', (event) => {
  if (!instance.primary || cleanupFinished) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  logEvent('main', 'stopping', { operation: 'application' })
  background?.dispose()
  updates?.stop()
  backend?.settings.accounts.cancel()
  // 退出时先结束渲染进程，避免页面把随后关闭的 WebSocket 当成意外断线。
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
  Promise.resolve()
    .then(() => backend?.speech.close?.())
    .catch((error) => logFault(error, { source: 'main', operation: 'speech.close' }))
    .then(() => transport?.close())
    .catch((error) => logFault(error, { source: 'main', operation: 'transport.close' }))
    .then(() => backend?.close())
    .catch((error) => logFault(error, { source: 'main', operation: 'backend.close' }))
    .then(() => speechProcess?.close())
    .then((confirmedPid) => backend?.speech.processStopped?.(confirmedPid))
    .then(() => uiPreferences?.flush())
    .catch((error) => logFault(error, { source: 'main', operation: 'application.close' }))
    .finally(() => {
      feedback?.close()
      cleanupFinished = true
      if (updates?.installAfterCleanup()) {
        // NSIS 会再次请求退出。如果启动安装器失败，仍然结束已完成清理的实例。
        setTimeout(() => app.exit(0), 1000).unref()
      } else {
        // 先完成原退出链，更新安装器接管时不额外拉起旧版本。
        if (restartRequested) app.relaunch()
        app.exit(0)
      }
    })
})
if (instance.primary) {
  // Chromium 也使用缓存目录，需在 ready 事件前指定。
  try {
    const windowsAppDirectory =
      app.isPackaged && process.platform === 'win32' ? dirname(process.execPath) : undefined
    directories = resolveDataDirectories({
      platform: process.platform,
      home: app.getPath('home'),
      env: process.env,
      windowsAppDirectory
    })
    const readOnlyRoots = []
    if (app.isPackaged) {
      readOnlyRoots.push(process.resourcesPath, app.getAppPath())
      if (windowsAppDirectory) readOnlyRoots.push(windowsAppDirectory)
      if (process.platform === 'darwin')
        readOnlyRoots.push(dirname(dirname(dirname(process.execPath))))
    }
    validateDataDirectories(directories, readOnlyRoots)
    requireValue(
      !process.env.DSAKIKO_RESOURCE_ROOT,
      'legacy_resource_root',
      'DSAKIKO_RESOURCE_ROOT 已停用，请配置 DSAKIKO_RESOURCE_LIBRARY_DIR，并准备资源库中的基础模型。'
    )
    feedback = installFeedback(directories, () => mainWindow, checkSender)
    logEvent('main', 'started', {
      operation: 'application',
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch
    })
    const sessionData = join(directories.cacheRoot, 'chromium')
    mkdirSync(sessionData, { recursive: true })
    app.setPath('sessionData', sessionData)
  } catch (error) {
    logFault(error, { source: 'main', operation: 'application.directories' })
    console.error('目录配置失败', error)
    app.exit(1)
  }
  app
    .whenReady()
    .then(startApplication)
    .catch(async (error) => {
      try {
        await feedback?.startupFailure(error)
      } finally {
        app.quit()
      }
    })
}
