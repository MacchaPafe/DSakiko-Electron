import { loggedOperation, logEvent, logFault } from '../../backend/core/operation-log.js'
import { acceptsPrereleases } from '../../shared/contracts/downloads.js'
import { compareVersion } from '../../shared/contracts/update-versions.js'
import { failure, requireValue } from '../../backend/core/support.js'

const period = 60 * 60 * 1000

/** @typedef {{phase: string, version: string|null, releaseNotes: string|null, percent: number|null, error: string|null, installedVersion: string, source: 'cdn'|'github'|null}} UpdateSnapshot 更新状态。 */

/** @param {object} options 宿主、发布配置及状态监听器。 @returns {object} 程序更新控制器。 */
export function createUpdateController({
  app,
  settings,
  config,
  notify,
  quit,
  platform = process.platform,
  fetch: transport = fetch
}) {
  const installedVersion = app.getVersion()
  let state = {
    phase: 'idle',
    installedVersion,
    version: null,
    releaseNotes: null,
    percent: null,
    source: null,
    error: null
  }
  let ready = null
  let bridge = null
  let monitor = null
  let unsubscribe = null
  let refreshWhenDone = false
  let checking = null
  let userRequestedCheck = false
  let requestedWindowsInstall = null
  const lifetime = new AbortController()

  function report(phase, patch = {}) {
    if (lifetime.signal.aborted) return
    state = { ...state, phase, ...patch }
    notify(state)
  }

  function failed(error) {
    logFault(error, { source: 'main', operation: 'updates.check', notify: userRequestedCheck })
    report('error', { error: error?.message || String(error), percent: null })
  }

  async function selectedFeeds() {
    const { downloads: preferences } = await settings.get()
    const source = preferences.update === 'github' ? 'github' : 'cdn'
    const channel = acceptsPrereleases(preferences.prerelease, installedVersion) ? 'beta' : 'stable'
    const filename = platform === 'darwin' ? 'macos-arm64/appcast.xml' : 'windows-x64/update.json'
    const candidate = process.env.DSAKIKO_UPDATE_CANDIDATE
    const preview = source === 'cdn' && /^\d+-\d+$/.test(candidate ?? '')
    const prefix = preview ? `candidates/${candidate}/cdn/` : ''
    requireValue(config[source], 'update_unconfigured', '这个构建没有配置所选更新源。')
    const primary = { source, url: new URL(`${prefix}${channel}/${filename}`, config[source]).href }
    const fallback =
      source === 'cdn' && !preview && config.github
        ? { source: 'github', url: new URL(`${channel}/${filename}`, config.github).href }
        : null
    return { primary, fallback }
  }

  function progress(percent, phase = 'downloading') {
    report(phase, { percent: Number.isFinite(percent) ? percent : null })
  }

  async function sparkleAttempt(feed, found) {
    if (!bridge) {
      const { loadSparkleBridgeForApp } = await import('electron-sparkle-updater')
      bridge = await loadSparkleBridgeForApp((message) => console.warn(message))
      requireValue(bridge, 'update_unavailable', '无法加载 macOS 更新组件。')
    }
    lifetime.signal.throwIfAborted()
    requireValue(
      bridge.init({ appcastUrl: feed.url, publicEdKey: config.sparklePublicKey }),
      'update_unavailable',
      '无法启动 macOS 更新组件。'
    )
    bridge.setAutomaticChecks(false)
    const result = Promise.withResolvers()
    const abort = () => result.reject(lifetime.signal.reason)
    lifetime.signal.addEventListener('abort', abort, { once: true })
    bridge.setEventHandler((event) => {
      if (event.type === 'update-available') found(event)
      if (event.type === 'download-progress')
        progress(event.percent, event.phase === 'apply' ? 'preparing' : 'downloading')
      if (event.type === 'update-downloaded')
        result.resolve({
          updater: bridge,
          version: event.version,
          releaseNotes: event.releaseNotes
        })
      if (event.type === 'update-not-available') result.resolve(null)
      if (event.type === 'error') result.reject(new Error(event.message ?? '无法完成 macOS 更新。'))
    })
    try {
      bridge.checkForUpdates()
      return await result.promise
    } finally {
      lifetime.signal.removeEventListener('abort', abort)
      bridge.setEventHandler(null)
    }
  }

  async function windowsAttempt(feed, found, floor) {
    const { createWindowsUpdater } = await import('./windows.js')
    lifetime.signal.throwIfAborted()
    const options = floor
      ? [feed.url, config.windowsPublicKey, floor]
      : [feed.url, config.windowsPublicKey]
    const updater = createWindowsUpdater(...options)
    let downloaded = null
    let reportedError = null
    const onProgress = (event) => progress(event.percent)
    const onDownloaded = (info) => {
      downloaded = { updater, version: info.version, releaseNotes: info.releaseNotes }
    }
    const onError = (error) => {
      reportedError = error
    }
    updater.on('update-available', found)
    updater.on('download-progress', onProgress)
    updater.on('update-downloaded', onDownloaded)
    updater.on('error', onError)
    try {
      const result = await updater.checkForUpdates()
      if (result?.downloadPromise) await result.downloadPromise
      if (reportedError) throw reportedError
      return downloaded
    } finally {
      updater.off('update-available', found)
      updater.off('download-progress', onProgress)
      updater.off('update-downloaded', onDownloaded)
      updater.off('error', onError)
    }
  }

  async function attempt(feed, floor = null) {
    report('checking', {
      source: feed.source,
      version: null,
      releaseNotes: null,
      percent: null,
      error: null
    })
    let version = null
    function found(info) {
      version = info.version ?? null
      const releaseNotes =
        typeof info.releaseNotes === 'string' ? info.releaseNotes.trim() || null : null
      report('downloading', { version, releaseNotes })
    }
    try {
      const result =
        platform === 'darwin'
          ? await sparkleAttempt(feed, found)
          : await windowsAttempt(feed, found, floor)
      if (result) {
        result.version ??= version
        // Sparkle 恢复已准备的更新时可直接发出下载完成事件。
        const previousNotes = result.version === state.version ? state.releaseNotes : null
        result.releaseNotes =
          typeof result.releaseNotes === 'string'
            ? result.releaseNotes.trim() || null
            : previousNotes
      }
      if (floor && (!result?.version || compareVersion(result.version, floor) < 0)) {
        if (result && platform === 'darwin') bridge.discardDownloadedUpdate()
        throw failure('update_mirror_behind', `GitHub 暂未提供 ${floor} 或更高版本。`)
      }
      return { result }
    } catch (error) {
      lifetime.signal.throwIfAborted()
      let missing = error.problem?.code === 'update_feed_missing'
      // 当前 Sparkle 桥接只上报错误文字。仅在检查失败时复核索引的 HTTP 状态。
      if (platform === 'darwin' && !version && error.problem?.code !== 'update_unavailable') {
        const response = await transport(feed.url, {
          method: 'HEAD',
          redirect: 'error',
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)])
        }).catch(() => null)
        missing = response?.status === 404
      }
      return { error, missing, version }
    }
  }

  async function checkOnce() {
    if (!app.isPackaged || !['darwin', 'win32'].includes(platform)) {
      report('unavailable', { error: null })
      return
    }
    const { primary, fallback } = await selectedFeeds()
    if (ready?.requested === primary.url) return
    const publicKey = platform === 'darwin' ? config.sparklePublicKey : config.windowsPublicKey
    requireValue(publicKey, 'update_unconfigured', '这个构建没有配置更新公钥。')
    const previousReady = ready
    ready = null
    if (previousReady && platform === 'darwin') bridge?.discardDownloadedUpdate()
    let update = await attempt(primary)
    if (update.error && fallback && update.error.problem?.code !== 'update_unavailable') {
      const first = update
      console.warn('R2 更新失败，正在尝试 GitHub', first.error)
      logEvent('main', 'retry-mirror', { operation: 'updates.check' }, 'WARN')
      update = await attempt(fallback, first.version)
      if (first.missing && update.missing && !first.version) {
        report('empty', { version: null, percent: null, error: null })
        return
      }
      if (update.error)
        throw new Error(
          `R2 更新失败（${first.error.message}），GitHub 更新失败（${update.error.message}）`
        )
    }
    if (update.error) throw update.error
    if (!update.result) {
      report('current', { version: null, percent: null, error: null })
      return
    }
    ready = { requested: primary.url, updater: update.result.updater }
    report('ready', {
      version: update.result.version,
      releaseNotes: update.result.releaseNotes,
      percent: 100
    })
  }

  function check(userRequested = false) {
    userRequestedCheck ||= userRequested
    if (lifetime.signal.aborted) return Promise.resolve()
    checking ??= loggedOperation('main', 'updates.check', checkOnce, { notify: false })
      .catch(failed)
      .finally(() => {
        checking = null
        userRequestedCheck = false
        if (refreshWhenDone) {
          refreshWhenDone = false
          queueMicrotask(() => void check())
        }
      })
    return checking
  }

  return {
    snapshot: () => state,
    async start() {
      if (!app.isPackaged) return
      const { downloads: preferences } = await settings.get()
      if (preferences.prerelease === null)
        await settings.update({
          downloads: { prerelease: acceptsPrereleases(null, installedVersion) }
        })
      monitor = setInterval(() => void check(), period)
      monitor.unref()
      // 预发布偏好在下次检查时生效，只有首选镜像变动才主动刷新。
      let lastUpdateSource = preferences.update
      unsubscribe = await settings.observe(({ downloads }) => {
        if (downloads.update === lastUpdateSource) return
        lastUpdateSource = downloads.update
        if (checking) refreshWhenDone = true
        else void check()
      })
      void check()
    },
    check,
    async install() {
      requireValue(state.phase === 'ready' && ready, 'update_not_ready', '更新还没有准备完成。')
      if ((await selectedFeeds()).primary.url !== ready?.requested) {
        await check()
        return
      }
      if (platform === 'darwin') {
        ready.updater.setEventHandler((event) => {
          if (event.type === 'error') failed(new Error(event.message))
        })
        ready.updater.installUpdateNow()
      } else {
        requestedWindowsInstall = ready.updater
        quit()
      }
    },
    installAfterCleanup() {
      if (!requestedWindowsInstall) return false
      const updater = requestedWindowsInstall
      requestedWindowsInstall = null
      updater.on('error', failed)
      updater.quitAndInstall(false, true)
      return true
    },
    stop() {
      lifetime.abort()
      clearInterval(monitor)
      unsubscribe?.()
      bridge?.setEventHandler(null)
    }
  }
}
