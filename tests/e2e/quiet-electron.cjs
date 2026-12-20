// 仅由测试进程通过 Electron -r 加载。必须在新窗口第一次 show 之前接管，事后隐藏会先打断输入法。
const { app, dialog } = require('electron')
if (process.platform === 'darwin') {
  app.setActivationPolicy('prohibited')
  // 后台模式恢复 Dock 会改变激活策略，测试进程不能抢走用户的输入焦点。
  app.dock.hide = () => {}
  app.dock.show = async () => {}
}
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('mute-audio')

// 隐藏的窗口仍然绘制真实页面。只在宿主边界模拟可见性，保留原有的显示、关闭和二次启动通知。
const native = new Map()
let intrusion
app.on('did-become-active', () => {
  intrusion ??= '应用被激活'
})
app.on('browser-window-focus', () => {
  intrusion ??= '窗口获得焦点'
})
app.on('browser-window-created', (_, win) => {
  const isVisible = win.isVisible.bind(win)
  native.set(win, isVisible)
  win.on('show', () => {
    if (isVisible()) intrusion ??= '窗口已显示'
  })
  win.once('closed', () => native.delete(win))
  win.setFocusable(false)
  win.setSkipTaskbar(true)
  win.webContents.setBackgroundThrottling(false)
  let visible = false
  let focusRequested = false
  function display(value) {
    if (visible === value) return
    visible = value
    if (!visible) focusRequested = false
    win.emit(value ? 'show' : 'hide')
  }
  win.isVisible = () => visible
  win.show = win.showInactive = () => display(true)
  win.hide = () => display(false)
  win.focus = () => {
    focusRequested = true
  }
  win.testWakeRequested = () => visible && focusRequested
})

// 断言必须读取真实的系统窗口状态，不能把上面提供给应用的可见性当作依据。
globalThis.checkQuietWindows = () => {
  if (intrusion) throw new Error('后台测试打断桌面操作：' + intrusion)
  if (!native.size || [...native].some(([win, visible]) => visible() || win.isFocused()))
    throw new Error('后台测试出现了可见窗口或取得了系统焦点。')
}

// 没有准备返回值的系统对话框不应等待用户操作。具体场景可照常注入自己的选择结果。
for (const name of ['showOpenDialog', 'showSaveDialog', 'showMessageBox', 'showErrorBox']) {
  dialog[name] = () => {
    throw new Error('后台测试需要预设系统对话框结果：' + name)
  }
}
