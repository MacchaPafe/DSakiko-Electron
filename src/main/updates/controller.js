import { acceptsPrereleases } from '../../shared/contracts/downloads.js'
import { requireValue } from '../../backend/core/support.js'

const active = new Set(['checking', 'downloading', 'preparing'])
const period = 60 * 60 * 1000

/** @typedef {{phase: string, version: string|null, percent: number|null, error: string|null, installedVersion: string, source: 'cdn'|'github'|null}} UpdateSnapshot 更新状态。 */

/** @param {object} options 宿主、发布配置及状态监听器。 @returns {object} 程序更新控制器。 */
export function createUpdateController({
  app,
  settings,
  config,
  notify,
  quit,
  platform = process.platform
}) {
  const installedVersion = app.getVersion()
  let state = {
    phase: 'idle',
    installedVersion,
    version: null,
    percent: null,
    source: null,
    error: null
  }
  let feed = null
  let bridge = null
  let windows = null
  let monitor = null
  let unsubscribe = null
  let refreshWhenDone = false
  let checking = null
  let requestedWindowsInstall = false

  function report(phase, patch = {}) {
    state = { ...state, phase, ...patch }
    notify(state)
    if (refreshWhenDone && !active.has(phase)) {
      refreshWhenDone = false
      queueMicrotask(() => {
        void (checking ?? Promise.resolve()).then(check)
      })
    }
  }

  function failed(error) {
    report('error', { error: error?.message || String(error), percent: null })
  }

  function handleSparkle(event) {
    if (event.type === 'checking') report('checking')
    if (event.type === 'update-available') report('downloading', { version: event.version ?? null })
    if (event.type === 'download-progress') {
      const phase = event.phase === 'apply' ? 'preparing' : 'downloading'
      report(phase, { percent: Number.isFinite(event.percent) ? event.percent : null })
    }
    if (event.type === 'update-downloaded')
      report('ready', { version: event.version ?? state.version, percent: 100 })
    if (event.type === 'update-not-available') report('current', { version: null, percent: null })
    if (event.type === 'error') failed(event.message ?? '无法完成 macOS 更新。')
  }

  async function selectedFeed() {
    const preferences = await settings.get('downloads')
    const base = preferences.update === 'github' ? config.github : config.cdn
    const channel = acceptsPrereleases(preferences.prerelease, installedVersion) ? 'beta' : 'stable'
    const filename = platform === 'darwin' ? 'macos-arm64/appcast.xml' : 'windows-x64/update.json'
    requireValue(base, 'update_unconfigured', '这个构建没有配置所选更新源。')
    const candidate = process.env.DSAKIKO_UPDATE_CANDIDATE
    const preview = preferences.update === 'cdn' && /^\d+-\d+$/.test(candidate ?? '')
    const prefix = preview ? `candidates/${candidate}/cdn/` : ''
    return {
      source: preferences.update,
      url: new URL(`${prefix}${channel}/${filename}`, base).href
    }
  }

  async function checkOnce() {
    if (!app.isPackaged || !['darwin', 'win32'].includes(platform)) {
      report('unavailable', { error: null })
      return
    }
    const selection = await selectedFeed()
    if (active.has(state.phase) || (state.phase === 'ready' && feed?.url === selection.url)) return
    report('checking', { source: selection.source, version: null, percent: null, error: null })
    if (platform === 'darwin') {
      requireValue(
        config.sparklePublicKey,
        'update_unconfigured',
        '这个构建没有配置 Sparkle 公钥。'
      )
      if (!bridge) {
        const { loadSparkleBridgeForApp } = await import('electron-sparkle-updater')
        bridge = await loadSparkleBridgeForApp((message) => console.warn(message))
        requireValue(bridge, 'update_unavailable', '无法加载 macOS 更新组件。')
        bridge.setEventHandler(handleSparkle)
      }
      requireValue(
        bridge.init({ appcastUrl: selection.url, publicEdKey: config.sparklePublicKey }),
        'update_unavailable',
        '无法启动 macOS 更新组件。'
      )
      bridge.setAutomaticChecks(false)
      feed = selection
      bridge.checkForUpdates()
    } else {
      requireValue(
        config.windowsPublicKey,
        'update_unconfigured',
        '这个构建没有配置 Windows 更新公钥。'
      )
      const { createWindowsUpdater } = await import('./windows.js')
      windows?.removeAllListeners()
      windows = createWindowsUpdater(selection.url, config.windowsPublicKey)
      windows.on('update-available', (info) => report('downloading', { version: info.version }))
      windows.on('download-progress', (progress) =>
        report('downloading', { percent: progress.percent })
      )
      windows.on('update-downloaded', (info) =>
        report('ready', { version: info.version, percent: 100 })
      )
      windows.on('update-not-available', () => report('current'))
      windows.on('error', failed)
      feed = selection
      const result = await windows.checkForUpdates()
      if (result?.downloadPromise) await result.downloadPromise
    }
  }

  function check() {
    checking ??= checkOnce()
      .catch(failed)
      .finally(() => {
        checking = null
      })
    return checking
  }

  return {
    snapshot: () => state,
    async start() {
      if (!app.isPackaged) return
      const preferences = await settings.get('downloads')
      if (preferences.prerelease === null)
        await settings.update({
          downloads: { prerelease: acceptsPrereleases(null, installedVersion) }
        })
      monitor = setInterval(() => void check(), period)
      monitor.unref()
      let last = `${preferences.update}/${acceptsPrereleases(preferences.prerelease, installedVersion)}`
      unsubscribe = await settings.observe(({ downloads }) => {
        const next = `${downloads.update}/${acceptsPrereleases(downloads.prerelease, installedVersion)}`
        if (next === last) return
        last = next
        if (active.has(state.phase)) refreshWhenDone = true
        else void check()
      })
      void check()
    },
    check,
    async install() {
      requireValue(state.phase === 'ready', 'update_not_ready', '更新还没有准备完成。')
      if ((await selectedFeed()).url !== feed.url) {
        await check()
        return
      }
      if (platform === 'darwin') bridge.installUpdateNow()
      else {
        requestedWindowsInstall = true
        quit()
      }
    },
    installAfterCleanup() {
      if (!requestedWindowsInstall) return false
      requestedWindowsInstall = false
      windows.quitAndInstall(false, true)
      return true
    },
    stop() {
      clearInterval(monitor)
      unsubscribe?.()
      bridge?.setEventHandler(null)
    }
  }
}
