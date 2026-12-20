import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 创建桌面主窗口；页面加载由应用入口负责。
 * @param {import('electron').Rectangle} [bounds] 同一次运行中已释放窗口的位置。
 * @returns {BrowserWindow} 尚未加载页面的窗口。
 */
export function createMainWindow(bounds) {
  const resourceRoot = app.isPackaged ? process.resourcesPath : app.getAppPath()
  const background = () => (nativeTheme.shouldUseDarkColors ? '#22242D' : '#FAF9F6')
  const overlay = () => ({
    color: '#00000000',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#F3F0ED' : '#303443'
  })
  const workArea = screen.getPrimaryDisplay().workAreaSize
  /** @type {import('electron').BrowserWindowConstructorOptions} */
  const windowOptions = {
    title: '数字小祥',
    // macOS 的应用图标由打包资源管理，避免覆盖后续的系统外观变体。
    icon: process.platform === 'darwin' ? undefined : join(resourceRoot, 'resources', 'icon.png'),
    width: Math.min(1360, workArea.width),
    height: Math.min(860, workArea.height),
    minWidth: Math.min(1024, workArea.width),
    minHeight: Math.min(680, workArea.height),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: background(),
    webPreferences: {
      // 构建后窗口代码与入口合并到 out/main/index.js。
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  }

  // 保留原生窗口按钮，并把按钮占用的区域交给页面布局避让。
  if (process.platform === 'darwin') {
    windowOptions.titleBarStyle = 'hiddenInset'
    windowOptions.titleBarOverlay = true
    // 原生窗口先扩展、网页尚未合成时，沿用普通舞台的深色底。
    windowOptions.backgroundColor = '#292939'
  } else if (process.platform === 'win32') {
    windowOptions.titleBarStyle = 'hidden'
    // 由页面统一绘制底板，避免 Electron 给每个按钮分别叠加背景色。
    windowOptions.titleBarOverlay = overlay()
  }

  if (
    bounds &&
    screen
      .getAllDisplays()
      .some(
        ({ workArea: area }) =>
          bounds.x + bounds.width > area.x + 80 &&
          bounds.x < area.x + area.width - 80 &&
          bounds.y >= area.y &&
          bounds.y < area.y + area.height - 80
      )
  )
    Object.assign(windowOptions, bounds)
  const window = new BrowserWindow(windowOptions)

  function updateTheme() {
    if (process.platform === 'win32') window.setTitleBarOverlay(overlay())
    if (process.platform !== 'darwin') window.setBackgroundColor(background())
  }
  nativeTheme.on('updated', updateTheme)
  const session = window.webContents.session
  window.once('closed', () => {
    nativeTheme.off('updated', updateTheme)
    // 默认会话的生命周期比窗口长，避免权限回调一直持有已经销毁的窗口。
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mainPage =
      !window.isDestroyed() &&
      contents === window.webContents &&
      details.isMainFrame &&
      details.requestingUrl === contents.getURL()
    const microphone =
      permission === 'media' &&
      details.mediaTypes?.length === 1 &&
      details.mediaTypes[0] === 'audio'
    // navigator.clipboard.writeText 也经过这里，无需授予剪贴板读取权限。
    callback(mainPage && (microphone || permission === 'clipboard-sanitized-write'))
  })
  window.webContents.on('will-navigate', function preventNavigation(event) {
    event.preventDefault()
  })

  return window
}
