// 引导与主页共用一个轻量宿主。后端和数据目录仍由每个场景单独创建。
const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const { connection, rendererUrl, home } = JSON.parse(process.env.DSAKIKO_E2E_RENDERER)
const out = join(__dirname, '../../out')
const preferences = {}
app.whenReady().then(async () => {
  ipcMain.handle('host:backend-connection', () => connection)
  ipcMain.handle('host:runtime-info', () => ({
    platform: process.platform,
    appVersion: app.getVersion()
  }))
  ipcMain.handle('host:app-update', () => ({
    result: { status: 'current', currentVersion: app.getVersion() }
  }))
  ipcMain.handle('host:take-window-session', () => [])
  ipcMain.handle('host:background-settings', () => null)
  ipcMain.handle('host:get-window-visibility', () => true)
  ipcMain.handle('host:get-ui-preferences', () => preferences)
  ipcMain.handle('host:set-ui-preference', (_event, key, value) => {
    preferences[key] = value
  })
  const window = new BrowserWindow({
    show: false,
    width: home ? 1440 : 1360,
    height: home ? 1024 : 860,
    ...(home && process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', titleBarOverlay: true }
      : {}),
    webPreferences: {
      preload: join(out, 'preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  if (rendererUrl) await window.loadURL(rendererUrl)
  else await window.loadFile(join(out, 'renderer/index.html'))
  window.show()
})
app.on('window-all-closed', () => app.quit())
