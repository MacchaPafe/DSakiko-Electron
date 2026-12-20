import { contextBridge, ipcRenderer } from 'electron'

// 重建窗口时菜单点击可能早于 React 挂载。保留一次意图，避免重复压入设置页。
let openDevices
let devicesPending = false
ipcRenderer.on('host:open-devices', () => {
  if (openDevices) openDevices()
  else devicesPending = true
})

// IPC 只提供可信 bootstrap 和本地宿主能力；业务命令及演出快照统一使用 HTTP/WS。
/** @type {import('../shared/contracts/api.js').DesktopHost} */
const host = {
  getFeedbackNotices: () => ipcRenderer.invoke('feedback:list'),
  copyFeedbackId: (id) => ipcRenderer.invoke('feedback:copy', id),
  dismissFeedback: (id) => ipcRenderer.invoke('feedback:dismiss', id),
  exportFeedback: (id) => ipcRenderer.invoke('feedback:export', id),
  openFeedbackFolder: () => ipcRenderer.invoke('feedback:open'),
  reportFrontendError: (input) => ipcRenderer.invoke('feedback:report', input),
  onFeedbackChange(listener) {
    const receive = () => listener()
    ipcRenderer.on('feedback:changed', receive)
    return () => ipcRenderer.removeListener('feedback:changed', receive)
  },
  androidDownloads: () => ipcRenderer.invoke('host:android-downloads'),
  manageDevices: (action, id) => ipcRenderer.invoke('host:devices', action, id),
  getBackendConnection: () => ipcRenderer.invoke('host:backend-connection'),
  getRuntimeInfo: () => ipcRenderer.invoke('host:runtime-info'),
  reloadPage: () => ipcRenderer.invoke('host:reload-page'),
  restartApplication: () => ipcRenderer.invoke('host:restart-application'),
  getUiPreferences: () => ipcRenderer.invoke('host:get-ui-preferences'),
  setUiPreference: (key, value) => ipcRenderer.invoke('host:set-ui-preference', key, value),
  getStorageOverview: () => ipcRenderer.invoke('host:storage-overview'),
  getCharacterStorageUsage: () => ipcRenderer.invoke('host:storage-character-usage'),
  previewStorageCleanup: () => ipcRenderer.invoke('host:preview-storage-cleanup'),
  cleanStorage: (ids) => ipcRenderer.invoke('host:clean-storage', ids),
  openStorageFolder: (id) => ipcRenderer.invoke('host:open-storage-folder', id),
  selectVertexAccount: () => ipcRenderer.invoke('host:select-vertex-account'),
  chatGPTAccount: (action, id) => ipcRenderer.invoke('host:chatgpt-account', action, id),
  openProviderKeyPage: (provider) => ipcRenderer.invoke('host:open-provider-key-page', provider),
  openWebSource: (href) => ipcRenderer.invoke('host:open-web-source', href),
  dialogueFile: (request) => ipcRenderer.invoke('host:dialogue-file', request),
  importAttachment: (input) => ipcRenderer.invoke('host:import-attachment', input),
  saveChatArchive: (asset) => ipcRenderer.invoke('host:save-chat-archive', asset),
  saveDiagnosticJson: (input) => ipcRenderer.invoke('host:save-diagnostic-json', input),
  importFiles: (options) => ipcRenderer.invoke('host:import-files', options),
  selectLegacyDirectory: () => ipcRenderer.invoke('host:select-legacy-directory'),
  importOutfitDirectory: (target) => ipcRenderer.invoke('host:import-outfit-directory', target),
  getWindowCloseBehavior: () => ipcRenderer.invoke('host:get-window-close-behavior'),
  setWindowCloseBehavior: (behavior) =>
    ipcRenderer.invoke('host:set-window-close-behavior', behavior),
  getBackgroundSettings: () => ipcRenderer.invoke('host:background-settings'),
  setBackgroundSetting: (key, value) => ipcRenderer.invoke('host:set-background', key, value),
  takeWindowSession: () => ipcRenderer.invoke('host:take-window-session'),
  onOpenDevices(listener) {
    openDevices = listener
    if (devicesPending) {
      devicesPending = false
      listener()
    }
    return () => {
      if (openDevices === listener) openDevices = undefined
    }
  },
  onPrepareRelease(listener) {
    function receive(_event, request) {
      const entries = listener()
      if (entries) ipcRenderer.send('host:release-window', request, entries)
    }
    ipcRenderer.on('host:prepare-release', receive)
    return () => ipcRenderer.removeListener('host:prepare-release', receive)
  },
  getWindowVisibility: () => ipcRenderer.invoke('host:get-window-visibility'),
  appUpdate: (action) => ipcRenderer.invoke('host:app-update', action),
  onAppUpdate(listener) {
    const receive = (_event, state) => listener(state)
    ipcRenderer.on('host:update-state', receive)
    return () => ipcRenderer.removeListener('host:update-state', receive)
  },
  onWindowVisibility(listener) {
    const receive = (_event, visible) => listener(visible)
    ipcRenderer.on('host:window-visibility', receive)
    return () => ipcRenderer.removeListener('host:window-visibility', receive)
  }
}
contextBridge.exposeInMainWorld('dsakikoHost', host)
