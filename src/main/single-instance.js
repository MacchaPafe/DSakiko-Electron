/**
 * 在后端打开数据前取得实例锁。重复启动和 Dock 唤醒都走同一个窗口创建入口。
 * @param {import('electron').App} app Electron 应用。
 * @param {() => void} restore 恢复窗口，必要时重建。
 * @returns {{primary: boolean, ready: () => void}} 是否允许启动，以及宿主就绪通知。
 */
export function installSingleInstance(app, restore) {
  const primary = app.requestSingleInstanceLock()
  let requested = false
  let ready = false
  if (primary) {
    app.on('second-instance', () => {
      if (ready) restore()
      else requested = true
    })
    // macOS 首次启动时也可能发送 activate，不能因此取消后台启动。
    app.on('activate', () => {
      if (ready) restore()
    })
  } else app.quit()
  return {
    primary,
    ready() {
      ready = true
      if (requested) restore()
    }
  }
}
