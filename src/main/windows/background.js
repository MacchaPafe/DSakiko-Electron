import { logFault } from '../../backend/core/operation-log.js'
import { requireValue, SerialQueue } from '../../backend/core/support.js'
import { publishWindowVisibility } from './close-behavior.js'

const releaseDelay = 5 * 60 * 1000

/** @typedef {{menuOnly:boolean, release:boolean, startHidden:boolean}} BackgroundPreferences 仅本机有效的桌面偏好。 */

/**
 * 窗口、托盘和后端有不同的生命周期。只有明确关窗才计时，最小化和系统遮挡不释放页面。
 * @param {object} options 窗口工厂、宿主入口和保存在本机的偏好。
 * @returns {object} 后台启动、关窗、恢复、释放与退出入口。
 */
export function createBackground({
  app,
  platform,
  getWindow,
  createWindow,
  createTray,
  isQuitting,
  preferences,
  save
}) {
  const mac = platform === 'darwin'
  const supported = mac || platform === 'win32'
  const loginSupported = supported && app.isPackaged
  const queue = new SerialQueue()
  let options = { menuOnly: false, startHidden: false, release: true, ...preferences }
  let tray
  let dockHidden = false
  let timer
  let generation = 0
  let pendingRelease
  let hiddenWindow
  let session
  let bounds
  let opening = false
  let devicesRequested = false

  function ensureTray() {
    tray ??= createTray(restore)
  }

  function showDock() {
    if (!dockHidden) return
    dockHidden = false
    void app.dock
      .show()
      .then(() => {
        // 用户可能在 Dock 的异步动画结束前再次关窗。
        if (dockHidden) app.dock.hide()
        else if (!options.menuOnly) {
          // 仅本次后台启动时创建的临时入口，等程序坞真正恢复后再移除。
          tray?.destroy()
          tray = null
        }
      })
      .catch((error) => logFault(error, { source: 'main', operation: 'dock.show' }))
  }

  function cancelRelease() {
    generation++
    pendingRelease = undefined
    clearTimeout(timer)
    hiddenWindow = null
  }

  function restore(devices = false) {
    if (isQuitting()) return
    cancelRelease()
    devicesRequested ||= devices
    showDock()
    if (opening) return
    let window = getWindow()
    if (!window || window.isDestroyed()) {
      window = createWindow(bounds)
      opening = true
      window.on('show', () => {
        // 崩溃恢复等原生路径也可能直接显示窗口。
        if (hiddenWindow !== window) return
        cancelRelease()
        showDock()
      })
      window.once('closed', () => {
        opening = false
        if (hiddenWindow === window) cancelRelease()
      })
      window.once('ready-to-show', () => {
        opening = false
        if (!isQuitting() && !window.isDestroyed()) restore()
      })
      return
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    publishWindowVisibility(window)
    if (devicesRequested) {
      devicesRequested = false
      window.webContents.send('host:open-devices')
    }
  }

  function scheduleRelease(window) {
    if (!options.release) return
    pendingRelease = undefined
    const request = ++generation
    timer = setTimeout(() => {
      if (!canRelease(window, request)) return
      // 页面只在能安全恢复时应答，超时、正在编辑或页面无响应都继续保留窗口。
      pendingRelease = request
      window.webContents.send('host:prepare-release', request)
      scheduleRetry(window, request)
    }, releaseDelay)
    timer.unref?.()
  }

  function scheduleRetry(window, request) {
    timer = setTimeout(() => {
      if (canRelease(window, request)) scheduleRelease(window)
    }, 10000)
    timer.unref?.()
  }

  function canRelease(window, request) {
    return (
      !isQuitting() &&
      request === generation &&
      window === hiddenWindow &&
      window === getWindow() &&
      !window.isDestroyed() &&
      !window.isVisible() &&
      options.release
    )
  }

  function release(window, request, entries) {
    if (request !== pendingRelease || !canRelease(window, request) || !Array.isArray(entries))
      return
    const safe = entries.every(
      (item) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        /^(dsakiko\.home\.draft\.v1\.|reading\.)/.test(item[0]) &&
        typeof item[1] === 'string'
    )
    if (!safe) return
    session = entries
    bounds = window.getNormalBounds()
    cancelRelease()
    window.destroy()
  }

  function hide(window) {
    if (isQuitting() || hiddenWindow === window || window.isDestroyed()) return
    // 托盘创建失败时窗口保持可见，避免用户失去最后一个操作入口。
    if (!mac || options.menuOnly) ensureTray()
    window.hide()
    publishWindowVisibility(window)
    hiddenWindow = window
    if (mac && options.menuOnly) {
      dockHidden = true
      app.dock.hide()
    }
    scheduleRelease(window)
  }

  function start(background) {
    const hidden = supported && (background ?? options.startHidden)
    if (hidden || (mac && options.menuOnly)) {
      try {
        ensureTray()
      } catch (error) {
        logFault(error, { source: 'main', operation: 'tray.create', notify: true })
        restore()
        return
      }
    }
    if (!hidden) restore()
    else if (mac) {
      dockHidden = true
      app.dock.hide()
    }
  }

  function read() {
    if (!supported) return null
    const login = loginSupported ? app.getLoginItemSettings() : null
    return {
      ...options,
      login: login ? login.openAtLogin : null,
      needsApproval: login?.status === 'requires-approval'
    }
  }

  function set(key, value) {
    return queue.run('background', async () => {
      requireValue(supported && typeof value === 'boolean', 'invalid_preference')
      if (key === 'login') {
        requireValue(loginSupported, 'unsupported_platform')
        app.setLoginItemSettings({ openAtLogin: value })
        return read()
      }
      requireValue(
        ['release', 'startHidden'].includes(key) || (mac && key === 'menuOnly'),
        'invalid_preference'
      )
      const next = { ...options, [key]: value }
      if (mac && next.menuOnly) ensureTray()
      try {
        await save(next)
        options = next
      } finally {
        if (mac && !options.menuOnly && !dockHidden) {
          tray?.destroy()
          tray = null
        }
      }
      if (hiddenWindow && key === 'release') {
        clearTimeout(timer)
        generation++
        scheduleRelease(hiddenWindow)
      }
      return read()
    })
  }

  return {
    start,
    restore,
    hide,
    read,
    set,
    release,
    takeSession() {
      const current = session
      session = undefined
      return current
    },
    dispose() {
      cancelRelease()
      tray?.destroy()
      tray = null
      session = undefined
    }
  }
}
