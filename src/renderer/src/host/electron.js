import { createUiPreferences } from './ui-preferences.js'
import { createLifecycle } from './lifecycle.js'
import { reportFrontendError } from './report-error.js'

/** 诊断用随机标识不参与鉴权。禁用本地存储时只区分当前连接。 */
function clientIdentity(storage) {
  const id = globalThis.crypto.randomUUID()
  try {
    const key = 'dsakiko.client-id'
    const saved = storage?.getItem(key)
    if (saved && /^[a-f0-9-]{36}$/i.test(saved)) return saved
    storage?.setItem(key, id)
  } catch {
    /* 隐私模式可能不提供持久存储。 */
  }
  return id
}

function storage(view, key) {
  try {
    return view[key] ?? null
  } catch {
    return null
  }
}

function windowControls(bridge, browser, session) {
  function observeWindowControls(onChange) {
    const overlay = browser.windowControlsOverlay
    overlay?.addEventListener('geometrychange', onChange)
    return () => overlay?.removeEventListener('geometrychange', onChange)
  }

  function windowControlsPlacement() {
    const overlay = browser.windowControlsOverlay
    if (!overlay?.visible) return undefined
    const platform = browser.userAgentData?.platform ?? browser.platform
    if (!/^win/i.test(platform)) return 'system'
    const area = overlay.getTitlebarAreaRect()
    // Windows 全屏时 Electron 仍可能报告一像素高的窗口边缘。
    if (area.height <= 1) return undefined
    // 按实际保留区域定位底板，兼容 Electron 在从右向左的系统语言下镜像按钮的位置。
    return area.x > 0 ? 'left' : 'right'
  }

  async function getClosePolicy() {
    const { platform } = await bridge.getRuntimeInfo()
    if (platform === 'win32')
      return { kind: 'configurable', behavior: await bridge.getWindowCloseBehavior() }
    return { kind: platform === 'darwin' ? 'keep-running' : 'quit' }
  }
  return {
    getBackgroundSettings: bridge.getBackgroundSettings,
    setBackgroundSetting: bridge.setBackgroundSetting,
    onOpenDevices: bridge.onOpenDevices,
    onPrepareRelease(canRelease) {
      return bridge.onPrepareRelease(() => {
        if (!session || !canRelease()) return null
        // 不复制临时令牌、实验状态或其他页面数据。应用退出即丢弃这份内存快照。
        const entries = []
        for (let i = 0; i < session.length; i++) {
          const key = session.key(i)
          if (key?.startsWith('dsakiko.home.draft.v1.') || key?.startsWith('reading.'))
            entries.push([key, session.getItem(key)])
        }
        return entries
      })
    },
    subscribe: observeWindowControls,
    getPlacement: windowControlsPlacement,
    getClosePolicy,
    setCloseBehavior: bridge.setWindowCloseBehavior
  }
}

/**
 * @param {Window & {dsakikoHost:import('../../../shared/contracts/api.js').DesktopHost}} view 当前窗口，只有此处接触原生桥。
 * @param {typeof import('../backend/client.js').createBackendClient} createClient 业务客户端工厂。
 * @param {typeof import('../backend/transport.js').createHttpTransport} createTransport Electron 的 HTTP 适配器工厂。
 * @returns {import('./platform.js').PlatformHost} Electron 本机宿主，凭据只传给本次连接。
 */
export function createElectronPlatform(view, createClient, createTransport) {
  const bridge = view.dsakikoHost
  if (!bridge) throw new Error('无法连接桌面宿主，请重新打开程序。')
  const browser = view.navigator
  const cache = storage(view, 'localStorage')
  const clientId = clientIdentity(cache)
  const session = storage(view, 'sessionStorage')
  let restored
  async function restoreSession() {
    if (!session) return
    const entries = await bridge.takeWindowSession()
    for (const [key, value] of entries ?? []) session.setItem(key, value)
  }
  return {
    connection: {
      async connect() {
        restored ??= restoreSession()
        await restored
        const connection = await bridge.getBackendConnection()
        return createClient({
          transport: createTransport(connection),
          clientId,
          onTransportError: (error) => reportFrontendError('renderer.network', error)
        })
      }
    },
    lifecycle: createLifecycle({
      readVisible: bridge.getWindowVisibility,
      watchVisible: bridge.onWindowVisibility,
      page: view.document,
      view
    }),
    // 开发时退出会连带结束 Vite，fresh-temp 还会清理临时档案。当前实验都只需重建渲染端。
    restart: import.meta.env?.DEV
      ? { kind: 'page', run: bridge.reloadPage }
      : { kind: 'application', run: bridge.restartApplication },
    preferences: createUiPreferences({
      read: bridge.getUiPreferences,
      write: bridge.setUiPreference
    }),
    session,
    cache,
    shortcutModifier: /^mac/i.test(browser.userAgentData?.platform ?? browser.platform)
      ? 'meta'
      : 'ctrl',
    windowControls: windowControls(bridge, browser, session),
    updates: { run: bridge.appUpdate, subscribe: bridge.onAppUpdate },
    clipboard: { writeText: (text) => browser.clipboard.writeText(text) },
    media: { requestMicrophone: () => browser.mediaDevices.getUserMedia({ audio: true }) },
    links: { openExternal: bridge.openWebSource, openProviderKeyPage: bridge.openProviderKeyPage },
    files: {
      importLocal: bridge.importFiles,
      tryLocalAttachment(file, draftId, signal) {
        // 大附件复用主进程直传，原生调用一旦开始就等待结算，再由所属草稿负责清理。
        if (file.size <= 5 * 1024 * 1024 || !bridge.importAttachment) return null
        return file.arrayBuffer().then((buffer) => {
          signal?.throwIfAborted()
          return bridge.importAttachment({
            draftId,
            name: file.name,
            mediaType: file.type || 'application/octet-stream',
            bytes: new Uint8Array(buffer)
          })
        })
      },
      importOutfitDirectory: bridge.importOutfitDirectory,
      saveChatArchive: bridge.saveChatArchive,
      saveDiagnosticJson: bridge.saveDiagnosticJson,
      dialogueFile: bridge.dialogueFile,
      openStorageFolder: bridge.openStorageFolder
    },
    feedback: {
      list: bridge.getFeedbackNotices,
      copyId: bridge.copyFeedbackId,
      dismiss: bridge.dismissFeedback,
      exportLogs: bridge.exportFeedback,
      openFolder: bridge.openFeedbackFolder,
      report: bridge.reportFrontendError,
      subscribe: bridge.onFeedbackChange
    },
    localAdministration: {
      devices: bridge.manageDevices,
      androidDownloads: bridge.androidDownloads,
      storage: {
        overview: bridge.getStorageOverview,
        characterUsage: bridge.getCharacterStorageUsage,
        previewCleanup: bridge.previewStorageCleanup,
        clean: bridge.cleanStorage
      },
      selectVertexAccount: bridge.selectVertexAccount,
      chatGPTAccount: bridge.chatGPTAccount,
      selectLegacyDirectory: bridge.selectLegacyDirectory
    }
  }
}
