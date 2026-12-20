import { logFault } from '../../backend/core/operation-log.js'
import { requireValue, SerialQueue } from '../../backend/core/support.js'

/** @param {import('electron').BrowserWindow} window 主窗口。 @returns {void} 发布读取到的实际可见状态。 */
export function publishWindowVisibility(window) {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return
  const visible = window.isVisible() && !window.isMinimized()
  window.webContents.send('host:window-visibility', visible)
}

/**
 * 偏好队列归应用所有，重建窗口只需重新绑定关闭事件。
 * @param {object} options 宿主、后台入口和偏好存储。
 * @returns {object} 关闭策略及窗口绑定函数。
 */
export function installWindowCloseBehavior({ app, dialog, settings, platform, isQuitting, hide }) {
  const queue = new SerialQueue()

  async function getBehavior() {
    requireValue(platform === 'win32', 'unsupported_platform')
    return settings.get('application.windowCloseBehavior')
  }

  function saveBehavior(behavior) {
    requireValue(platform === 'win32', 'unsupported_platform')
    requireValue(['tray', 'quit'].includes(behavior), 'invalid_window_close_behavior')
    return settings.set('application.windowCloseBehavior', behavior).then(() => behavior)
  }

  async function closeWindow(window) {
    if (platform === 'darwin') return hide(window)
    if (platform !== 'win32') return app.quit()
    let behavior = await getBehavior()
    if (isQuitting() || window.isDestroyed()) return
    if (!behavior) {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        message: '关闭窗口时怎么处理？',
        detail: '缩小到托盘后，后台对话和设备连接可以继续。可在设置的「应用」中修改此偏好。',
        buttons: ['缩小到托盘', '退出程序', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      })
      if (response === 2 || isQuitting() || window.isDestroyed()) return
      behavior = await saveBehavior(response === 0 ? 'tray' : 'quit')
    }
    if (isQuitting() || window.isDestroyed()) return
    if (behavior === 'tray') hide(window)
    else app.quit()
  }

  function attach(window) {
    let pendingClose = false
    window.on('close', (event) => {
      if (isQuitting()) return
      event.preventDefault()
      if (pendingClose) return
      pendingClose = true
      void queue
        .run('preference', () => closeWindow(window))
        .catch((error) => {
          logFault(error, { source: 'main', operation: 'window.close', notify: true })
          if (!isQuitting() && !window.isDestroyed())
            dialog.showErrorBox('无法关闭窗口', '请重试。')
        })
        .finally(() => {
          pendingClose = false
        })
    })
    for (const event of ['show', 'hide', 'minimize', 'restore'])
      window.on(event, () => publishWindowVisibility(window))
  }

  return {
    attach,
    getBehavior,
    setBehavior: (behavior) => queue.run('preference', () => saveBehavior(behavior))
  }
}
