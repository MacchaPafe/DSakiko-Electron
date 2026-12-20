import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import { installSingleInstance } from '../../src/main/single-instance.js'
import { createBackground } from '../../src/main/windows/background.js'
import { installWindowCloseBehavior } from '../../src/main/windows/close-behavior.js'
import { Settings } from '../../src/backend/settings/interface.js'
import { readJson } from '../../src/backend/core/support.js'

function fixture(primary) {
  const app = new EventEmitter()
  app.requestSingleInstanceLock = vi.fn(() => primary)
  app.quit = vi.fn()
  const restore = vi.fn()
  const instance = installSingleInstance(app, restore)
  return { app, restore, instance }
}

test('重复启动立即退出第二实例，不需要创建后端或窗口', () => {
  const { app, restore, instance } = fixture(false)
  expect(instance.primary).toBe(false)
  expect(app.quit).toHaveBeenCalledOnce()
  expect(restore).not.toHaveBeenCalled()
  expect(app.listenerCount('second-instance')).toBe(0)
})

test('初始激活不打断后台启动，提前到达的第二次启动在就绪后处理', () => {
  const { app, restore, instance } = fixture(true)
  app.emit('activate')
  instance.ready()
  expect(restore).not.toHaveBeenCalled()
  app.emit('activate')
  expect(restore).toHaveBeenCalledOnce()
  const early = fixture(true)
  early.app.emit('second-instance')
  expect(early.restore).not.toHaveBeenCalled()
  early.instance.ready()
  expect(early.restore).toHaveBeenCalledOnce()
})

test('macOS 关窗隐藏，Windows 首次选择持久化并允许改为退出', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsakiko-window-'))
  try {
    const app = { name: '数字小祥', quit: vi.fn() }
    const dialog = { showMessageBox: vi.fn(async () => ({ response: 0 })) }
    const window = new EventEmitter()
    let visible = true
    Object.assign(window, {
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => false,
      webContents: { isDestroyed: () => false, send: vi.fn() },
      hide: vi.fn(() => {
        visible = false
      })
    })
    const settings = new Settings({
      directory,
      assets: {
        registerOwnerReader() {},
        commitReferences: (_owner, _value, save) => save()
      }
    })
    const event = { preventDefault: vi.fn() }
    let quitting = false
    const common = { app, window, dialog, settings, isQuitting: () => quitting }
    const mac = createBackground({ ...common, platform: 'darwin', getWindow: () => window })
    installWindowCloseBehavior({ ...common, platform: 'darwin', hide: mac.hide }).attach(window)
    window.emit('close', event)
    await expect.poll(() => window.hide.mock.calls.length).toBe(1)
    mac.dispose()
    expect(window.webContents.send).toHaveBeenLastCalledWith('host:window-visibility', false)
    expect(app.quit).not.toHaveBeenCalled()
    window.removeAllListeners()
    let restore
    Object.assign(window, {
      show: vi.fn(() => {
        visible = true
      }),
      focus: vi.fn()
    })
    const tray = createBackground({
      ...common,
      platform: 'win32',
      getWindow: () => window,
      createTray(wake) {
        restore = wake
        return { destroy: vi.fn() }
      }
    })
    const behavior = installWindowCloseBehavior({ ...common, platform: 'win32', hide: tray.hide })
    behavior.attach(window)
    window.emit('close', event)
    await expect.poll(() => window.hide.mock.calls.length).toBe(2)
    expect(await behavior.getBehavior()).toBe('tray')
    expect(
      (await readJson(join(directory, 'settings.json'))).settings.application.windowCloseBehavior
    ).toBe('tray')
    restore()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.webContents.send).toHaveBeenLastCalledWith('host:window-visibility', true)
    await behavior.setBehavior('quit')
    window.emit('close', event)
    await expect.poll(() => app.quit.mock.calls.length).toBe(1)
    expect(dialog.showMessageBox).toHaveBeenCalledOnce()
    tray.dispose()
    quitting = true
    const finalClose = { preventDefault: vi.fn() }
    window.emit('close', finalClose)
    expect(finalClose.preventDefault).not.toHaveBeenCalled()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

function backgroundFixture(preferences = {}, platform = 'darwin') {
  let window
  let quitting = false
  const app = {
    dock: { hide: vi.fn(), show: vi.fn(async () => {}) },
    isPackaged: true,
    getLoginItemSettings: vi.fn(() => ({ openAtLogin: false })),
    setLoginItemSettings: vi.fn()
  }
  const tray = { destroy: vi.fn() }
  const createTray = vi.fn(() => tray)
  const createWindow = vi.fn(() => {
    let visible = false
    let destroyed = false
    window = Object.assign(new EventEmitter(), {
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      getNormalBounds: () => ({ x: 1, y: 2, width: 1200, height: 800 }),
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      hide() {
        visible = false
      },
      show() {
        visible = true
      },
      focus: vi.fn(),
      webContents: { send: vi.fn(), isDestroyed: () => destroyed },
      destroy() {
        destroyed = true
        this.emit('closed')
      }
    })
    return window
  })
  const host = createBackground({
    app,
    platform,
    preferences,
    getWindow: () => window,
    createWindow,
    createTray,
    save: vi.fn(),
    isQuitting: () => quitting
  })
  return {
    host,
    app,
    createTray,
    tray,
    createWindow,
    current: () => window,
    quit() {
      quitting = true
      host.dispose()
    }
  }
}

test('菜单栏常驻，五分钟内唤醒取消释放，过期应答不会销毁新窗口', async () => {
  vi.useFakeTimers()
  try {
    const { host, app, createTray, tray, createWindow, current, quit } = backgroundFixture({
      menuOnly: true
    })
    host.start()
    expect(createTray).toHaveBeenCalledOnce()
    const first = current()
    first.emit('ready-to-show')
    host.hide(first)
    expect(app.dock.hide).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(299999)
    expect(first.webContents.send).not.toHaveBeenCalledWith(
      'host:prepare-release',
      expect.anything()
    )
    host.restore()
    expect(app.dock.show).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(300000)
    expect(first.isDestroyed()).toBe(false)
    host.hide(first)
    vi.advanceTimersByTime(300000)
    const [op, expired] = first.webContents.send.mock.lastCall
    expect(op).toBe('host:prepare-release')
    host.restore()
    host.hide(first)
    host.release(first, expired, [])
    expect(first.isDestroyed()).toBe(false)
    vi.advanceTimersByTime(300000)
    const request = first.webContents.send.mock.lastCall[1]
    host.release(first, request, [['token', 'invalid']])
    expect(first.isDestroyed()).toBe(false)
    const draft = [['dsakiko.home.draft.v1.new:t', '你好']]
    host.release(first, request, draft)
    expect(first.isDestroyed()).toBe(true)
    expect(tray.destroy).not.toHaveBeenCalled()
    host.restore(true)
    host.restore()
    const second = current()
    expect(createWindow).toHaveBeenCalledTimes(2)
    expect(createWindow).toHaveBeenLastCalledWith(first.getNormalBounds())
    expect(second.isVisible()).toBe(false)
    second.emit('ready-to-show')
    expect(second.webContents.send).toHaveBeenCalledWith('host:open-devices')
    expect(host.takeSession()).toEqual(draft)
    expect(host.takeSession()).toBeUndefined()
    expect(createTray).toHaveBeenCalledOnce()
    await host.set('menuOnly', false)
    expect(tray.destroy).toHaveBeenCalledOnce()
    quit()
    host.restore()
    expect(createWindow).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('Windows 直接后台启动不建窗口，托盘唤醒，禁止释放时保留原窗口并恢复最小化状态', async () => {
  vi.useFakeTimers()
  try {
    const { host, createTray, createWindow, current, quit, app } = backgroundFixture(
      { startHidden: true },
      'win32'
    )
    host.start()
    expect(createWindow).not.toHaveBeenCalled()
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
    createTray.mock.calls[0][0]()
    const first = current()
    first.emit('ready-to-show')
    first.isMinimized.mockReturnValueOnce(true)
    host.restore()
    expect(first.restore).toHaveBeenCalledOnce()
    await host.set('release', false)
    host.hide(first)
    vi.advanceTimersByTime(360000)
    expect(first.webContents.send).not.toHaveBeenCalledWith(
      'host:prepare-release',
      expect.anything()
    )
    await host.set('login', true)
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
    quit()
  } finally {
    vi.useRealTimers()
  }
})
