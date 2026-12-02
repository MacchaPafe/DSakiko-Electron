import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { launchElectron, root } from '../../tests/e2e/electron.js'

const releaseNotes = await readFile(join(root, 'docs/release-notes/0.1.0-beta.5.md'), 'utf8')

// 此函数由 Playwright 在预览进程里运行，仅替换该实例的更新命令。
function installPreview({ app, BrowserWindow, ipcMain, Menu, MenuItem }, notes) {
  const window = BrowserWindow.getAllWindows()[0]
  const target = '0.1.0-beta.5'
  let state
  function show(phase) {
    const installed = phase === 'current'
    state = {
      phase,
      installedVersion: installed ? target : '0.1.0-beta.4',
      version: installed ? null : target,
      releaseNotes: installed ? null : notes,
      percent: { downloading: 42, ready: 100 }[phase] ?? null,
      source: 'cdn',
      error: null
    }
    window.webContents.send('host:update-state', state)
  }
  ipcMain.removeHandler('host:app-update')
  ipcMain.handle('host:app-update', (event, action) => {
    if (event.sender !== window.webContents) throw new Error('未知的预览窗口。')
    if (action === 'install' && state.phase === 'ready') show('current')
    if (action === 'check') show('downloading')
    return { result: state }
  })

  const menu = Menu.getApplicationMenu() ?? new Menu()
  menu.append(
    new MenuItem({
      label: '更新预览',
      submenu: [
        { label: '下载中 · 42%', accelerator: 'CmdOrCtrl+1', click: () => show('downloading') },
        { label: '正在准备', accelerator: 'CmdOrCtrl+2', click: () => show('preparing') },
        { label: '更新已就绪', accelerator: 'CmdOrCtrl+3', click: () => show('ready') },
        { type: 'separator' },
        { label: '退出预览', click: () => app.quit() }
      ]
    })
  )
  Menu.setApplicationMenu(menu)
  show('downloading')
  window.show()
  window.focus()
}

const directory = await mkdtemp(join(tmpdir(), 'dsakiko-update-preview-'))
const roots = {
  appDataRoot: join(directory, 'app'),
  resourceLibraryRoot: join(directory, 'library'),
  cacheRoot: join(directory, 'cache')
}

let application
let closed = false
try {
  const backend = await createCoreBackend({
    ...roots,
    builtinDirectory: join(root, 'resources/builtin-characters'),
    scanReminders: false
  })
  try {
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
  } finally {
    await backend.close()
  }
  const env = {
    ...process.env,
    DSAKIKO_DATA_DIR: roots.appDataRoot,
    DSAKIKO_RESOURCE_LIBRARY_DIR: roots.resourceLibraryRoot,
    DSAKIKO_CACHE_DIR: roots.cacheRoot
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  application = await launchElectron({
    args: [root, '--user-data-dir=' + join(directory, 'desktop')],
    env
  })
  application.once('close', () => {
    closed = true
  })
  const page = await application.firstWindow()
  await page.getByRole('main', { name: '数字小祥主页' }).waitFor()
  await application.evaluate(installPreview, releaseNotes)
  await page.getByRole('button', { name: /正在下载更新.*42%/ }).waitFor()
  console.log(
    '预览已就绪。点侧栏圆环查看更新日志，用「更新预览」菜单或 Cmd/Ctrl + 1、2、3 切换状态。'
  )
  await application.waitForEvent('close', { timeout: 0 })
} finally {
  try {
    if (application && !closed) await application.close()
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
