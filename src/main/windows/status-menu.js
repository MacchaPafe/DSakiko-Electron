/**
 * 菜单栏和托盘归主进程持有。只在展开菜单时读取实时状态，不在后台轮询设备服务。
 * @param {object} options Electron 菜单接口、状态快照与窗口操作。
 * @returns {import('electron').Tray} 由应用退出或用户关闭菜单栏模式时释放。
 */
export function createStatusMenu({ app, Tray, Menu, icon, platform, status, restore }) {
  const tray = new Tray(icon)
  try {
    const mac = platform === 'darwin'
    const menu = Menu.buildFromTemplate([
      { label: '打开数字小祥', click: () => restore() },
      { label: '连接设备…', click: () => restore(true) },
      { type: 'separator' },
      { id: 'phone', label: '手机客户端', enabled: false },
      { id: 'web', label: '浏览器 WebUI', enabled: false },
      { id: 'connected', label: '在线设备', enabled: false },
      { type: 'separator' },
      { label: '退出数字小祥', accelerator: mac ? 'Command+Q' : undefined, click: () => app.quit() }
    ])
    const labels = { off: '已关闭', running: '已开启', waiting: '等待网络', failed: '启动失败' }
    function refresh() {
      const current = status()
      menu.getMenuItemById('phone').label = '手机客户端　' + (labels[current?.phone] ?? '不可用')
      menu.getMenuItemById('web').label = '浏览器 WebUI　' + (labels[current?.webUI] ?? '不可用')
      menu.getMenuItemById('connected').label = '在线设备　' + (current?.connected ?? 0) + ' 台'
    }
    refresh()
    menu.on('menu-will-show', refresh)
    tray.setToolTip('数字小祥')
    tray.setContextMenu(menu)
    if (!mac) tray.on('click', () => restore())
    return tray
  } catch (error) {
    tray.destroy()
    throw error
  }
}
