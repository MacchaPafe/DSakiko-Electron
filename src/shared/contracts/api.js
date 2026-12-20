/** @typedef {{backendRunId: string, status: 'running' | 'stopping'}} BackendHealth 一次后端运行的存活快照。 */
/** @typedef {{url: string, token: string, backendRunId: string}} HostProbe 仅供子进程探测宿主的受限凭据。 */

/* global __ENABLE_FAKE_DIAGNOSTICS__ */
const ENABLE_FAKE_DIAGNOSTICS =
  typeof __ENABLE_FAKE_DIAGNOSTICS__ !== 'undefined' && __ENABLE_FAKE_DIAGNOSTICS__

/**
 * HTTP 唯一公开方法表；未列出的存储、凭据、工具执行和调度写能力绝不接受远程调用。
 * true 表示命令需要按命令会话与序号去重；false 表示不使用命令缓存，不代表完全没有内部资源分配。
 * @type {Record<string, Record<string, boolean>>}
 */
export const API_METHODS = {
  onboarding: {
    getState: false,
    getBuiltinPreview: false,
    begin: true,
    returnToWelcome: true,
    skipLegacyImport: true,
    prepareOptionalResources: true,
    finish: true
  },
  notices: { list: false, dismiss: true },
  backgrounds: {
    catalog: false,
    preview: false,
    start: true,
    control: true,
    importImages: true,
    rename: true,
    remove: true
  },
  outfits: {
    listCharacters: false,
    setCharacter: true,
    catalog: false,
    getThumbnail: false,
    rename: true,
    setDefault: true,
    previewRemoval: false,
    remove: true,
    listJobs: false,
    start: true,
    control: true
  },
  setup: {
    getCatalog: false,
    getFeatureState: false,
    scanLegacy: false,
    createPlan: true,
    start: true,
    getJob: false,
    listJobs: false,
    controlJob: true,
    reviewVoiceUpdate: false,
    applyVoiceUpdate: true,
    previewVoiceRemoval: false,
    removeVoice: true,
    previewVersionRemoval: false,
    uninstallVersion: true,
    quoteVoiceUpdate: false,
    checkTurboMaterials: false,
    cleanVoice: true,
    previewRuntimeRemoval: false,
    uninstallRuntime: true
  },
  recognition: { prepare: false, transcribe: false, getState: false, cancel: false },
  conversations: {
    listChats: false,
    getSnapshot: false,
    getReplayMaterials: false,
    getStagePresentation: false,
    getStageBackground: false,
    getOfflineCatalog: false,
    getOfflineHistory: false,
    getOfflineIndex: false,
    getSubmissionReceipt: false,
    getStagePreview: false,
    inspectContext: false,
    listReminders: false,
    getReminder: false,
    createChat: true,
    createChatWithTurn: true,
    createTurn: true,
    generateScenario: true,
    stopTurn: true,
    recreateTurn: true,
    editAndRecreateTurn: true,
    editHistory: true,
    truncateFromTurn: true,
    rollback: true,
    forkChat: true,
    regenerateAudio: true,
    previewReading: false,
    compressHistory: true,
    retrySave: true,
    renameChat: true,
    setChatOrder: true,
    changeTools: true,
    listWorkspaceFiles: false,
    listLotteries: false,
    drawLottery: true,
    setWorldbookInfo: true,
    setCharacterSelection: true,
    setGenerationOptions: true,
    patchSettings: true,
    setSpeechOptions: true,
    setPresentation: true,
    cancelReminder: true,
    removeReminder: true,
    deleteChat: true,
    previewChatCleanup: false,
    deleteChats: true,
    exportChats: true,
    importChats: true
  },
  settings: {
    get: false,
    set: true,
    update: true,
    listConnections: false,
    listReasoningModels: false,
    saveToolCredential: true,
    getToolCredentialStatus: false,
    listProviderPresets: false,
    saveConnection: true,
    deleteConnection: true,
    reorderConnections: true,
    checkConnection: false,
    checkConnectionDraft: false,
    connectionAvailability: false
  },
  characters: {
    previewDeletion: false,
    previewFormDeletion: false,
    deleteForm: true,
    delete: true,
    list: false,
    get: false,
    save: true,
    resolveCapabilities: false,
    getPresentation: false,
    setOrder: true,
    deletePersona: true,
    formPersonas: false,
    listPersonas: false,
    getPersona: false,
    savePersona: true,
    resolvePersona: false
  },
  tools: { list: false },
  interactions: { list: false, complete: true },
  performance: {
    getProgress: false,
    getLocalStageMotions: false,
    setModelState: true,
    setActivity: true
  },
  assets: {
    inspect: false,
    collectUnused: false,
    addDraftAssets: true,
    upload: true,
    access: false,
    accessBatch: false,
    renewLeases: false,
    releaseLeases: false,
    renewAccess: false,
    releaseAccess: false,
    createDraft: true,
    renewDraft: false,
    discardDraft: true,
    removeDraftAssets: true,
    commitDraft: true,
    removeLibraryItem: true,
    listLibraryItems: false
  },
  diagnostics: {
    getState: false,
    comparePromptPrefix: false,
    prepareScenario: true,
    createScenarioChat: true,
    listChatRuns: false,
    getStepSnapshot: false,
    setChatCapture: true,
    clearChat: true,
    buildExportPreview: false,
    ...(ENABLE_FAKE_DIAGNOSTICS
      ? {
          startFakeServer: true,
          stopFakeServer: true,
          createDiagnosticChat: true,
          setPendingFakeScenario: true,
          setFakeScenario: true
        }
      : {})
  }
}

/** @typedef {{ code: string, message: string, retryable: boolean }} ApiProblem */
/**
 * @typedef {{address:string,name:string,label:string,available:boolean,selectable:boolean}} DeviceAddress 监听状态由后端判断。
 * @typedef {{id:string,address:string,expiresAt:number,link:string|null,shared:boolean,pending:null|{name:string,deviceId:string,kind:'native'|'web'}}} DeviceInvitation 待批准时不再展示链接。
 * @typedef {{name:string,address:string|null,label:string,selectable:boolean,available:boolean,error:string|null,discovery:'starting'|'published'|'failed'|null}} NativeAdapter 空网卡名仅用于本机测试。
 * @typedef {{network:{enabled:boolean,running:boolean,tlsPort:number,address:string|null,endpoint:string|null,interfaces:string[],all:boolean,discovery:boolean},addresses:NativeAdapter[],invitation:DeviceInvitation|null}} NativeDevices 独立监听，同地址时与网页共用二维码。
 * @typedef {{legacy?:boolean,nearby?:{id:string,expiresAt:number,digits:string,pending:{name:string,deviceId:string,kind:'native'}}|null,network?:{enabled:boolean,confirmed:boolean,single:boolean,address:string,running:boolean,error:string|null,webOrigin:string|null,webPort:number},addresses:DeviceAddress[],devices:{deviceId:string,name:string,createdAt:number,kind:'web'|'native'}[],invitation:DeviceInvitation|null,native?:NativeDevices}} DeviceList 桌面管理视图，无私钥或访问会话。
 * @typedef {object} DesktopHost Electron 专有能力，WebUI 使用自己的授权入口。
 * @property {() => Promise<{id:string,operation:string,count:number,summary?:string}[]>} getFeedbackNotices 查询未关闭的故障卡片。
 * @property {(id:string)=>Promise<void>} copyFeedbackId 将可见卡片的错误编号写入剪贴板。
 * @property {(id:string)=>Promise<void>} dismissFeedback 关闭指定故障。
 * @property {(id?:string)=>Promise<boolean>} exportFeedback 通过原生界面预览范围并保存反馈包。
 * @property {()=>Promise<void>} openFeedbackFolder 打开通用日志目录。
 * @property {(input:{operation:string,name:string,stack:string,cause?:object})=>Promise<string>} reportFrontendError 记录前端故障并返回编号。
 * @property {(listener:()=>void)=>()=>void} onFeedbackChange 订阅故障卡片变化。
 * @property {() => Promise<void>} reloadPage 由主进程刷新当前页面。
 * @property {() => Promise<void>} restartApplication 正常退出后重新启动。
 * @property {() => Promise<Record<string, object | string | boolean>>} getUiPreferences 读取本机界面偏好。
 * @property {(key: string, value: object | string | boolean) => Promise<void>} setUiPreference 原子保存一项界面偏好。
 * @property {() => Promise<object[]>} getStorageOverview 查询应用数据、资源和缓存占用。
 * @property {() => Promise<Record<string, object>>} getCharacterStorageUsage 查询各角色关联的空间占用与摘要。
 * @property {() => Promise<object[]>} previewStorageCleanup 预览宿主管理的清理项目。
 * @property {(ids: string[]) => Promise<object[]>} cleanStorage 清理所选类型并返回单项结果。
 * @property {(id: string) => Promise<void>} openStorageFolder 打开已配置的存储根目录。
 * @property {() => Promise<{result?:object,problem?:object}>} selectVertexAccount 通过系统选择器导入服务账号到后端草稿。
 * @property {(action:string,id?:string) => Promise<{result?:unknown,problem?:object}>} chatGPTAccount 管理订阅账号，返回公开状态。
 * @property {(action:'list'|'watchNearby'|'leaveNearby'|'refresh'|'invite'|'approve'|'cancel'|'rename'|'revoke'|'upgrade'|'configure'|'configureNative'|'inviteNative',id?:string|{deviceId:string,name:string}|{enabled?:boolean,confirmed?:boolean,address?:string,single?:boolean,interfaces?:string[],all?:boolean,discovery?:boolean,alternative?:boolean})=>Promise<DeviceList>} manageDevices 仅主窗口允许连接、改名和撤销。
 * @property {() => Promise<BackendConnection>} getBackendConnection 获取本次运行的业务连接，不把令牌写入日志或持久 URL。
 * @property {() => Promise<{platform: string, appVersion: string}>} getRuntimeInfo 宿主平台与应用版本。
 * @property {(provider: string) => Promise<void>} openProviderKeyPage 在默认浏览器打开受支持的密钥管理页。
 * @property {()=>Promise<import('../../main/updates/android-downloads.js').AndroidDownloads>} androidDownloads 已验签的公开安装包。
 * @property {(href:string)=>Promise<void>} openWebSource 打开用户选择的网页来源。
 * @property {(request: import('../../main/dialogue-file-links.js').DialogueFileRequest) => Promise<void>} dialogueFile 定位聊天文件或显示其系统菜单。
 * @property {(input:{bytes:Uint8Array,name:string,mediaType:string,draftId:string})=>Promise<object>} importAttachment 导入已选文件到对应草稿。
 * @property {(options: {purpose: import('./assets.js').AssetPurpose, directory?: boolean, entry?: string, draftId?: string, single?: boolean, extensions?: string[]}) => Promise<import('../../backend/resources/interface.js').AssetInfo[]>} importFiles 打开原生选择器并导入文件，只返回资源引用和元数据。
 * @property {(asset: import('./common.js').AssetRef) => Promise<boolean>} saveChatArchive 选择归档保存位置，取消返回 false。
 * @property {(input: { filename: string, content: string }) => Promise<boolean>} saveDiagnosticJson 选择诊断快照 JSON 保存位置，取消返回 false。
 * @property {() => Promise<{sourceId: string, name: string} | null>} selectLegacyDirectory 只授权扫描旧版目录，不复制整个目录。
 * @property {(target: import('../../backend/live2d-import/outfits.js').OutfitTarget) => Promise<{result?: {modelId: string, alreadyInstalled: boolean}, problem?: ApiProblem} | null>} importOutfitDirectory 选择并安装一个本地模型文件夹。
 * @property {() => Promise<'tray' | 'quit' | null>} getWindowCloseBehavior 读取 Windows 关闭窗口偏好。
 * @property {(behavior: 'tray' | 'quit') => Promise<'tray' | 'quit'>} setWindowCloseBehavior 保存 Windows 关闭窗口偏好。
 * @property {()=>Promise<BackgroundState|null>} getBackgroundSettings 读取后台策略和实际登录项。
 * @property {(key:string,value:boolean)=>Promise<BackgroundState>} setBackgroundSetting 修改本机后台行为。
 * @property {()=>Promise<Array<[string,string]>|undefined>} takeWindowSession 仅取回本进程内暂存的输入和阅读位置。
 * @property {(listener:()=>Array<[string,string]>|null)=>()=>void} onPrepareRelease 安全释放前取得页面快照。
 * @property {(listener:()=>void)=>()=>void} onOpenDevices 从托盘进入连接设备。
 * @property {() => Promise<boolean>} getWindowVisibility 读取主窗口是否可见且未最小化。
 * @property {(listener: (visible: boolean) => void) => () => void} onWindowVisibility 订阅窗口可见性变更。
 * @property {(action: 'state'|'check'|'install') => Promise<{result?: import('../../main/updates/controller.js').UpdateSnapshot, problem?: Problem}>} appUpdate 程序更新宿主命令。
 * @property {(listener: (state: import('../../main/updates/controller.js').UpdateSnapshot) => void) => () => void} onAppUpdate 订阅程序更新状态。
 */

/** @typedef {{ baseUrl: string, token: string }} BackendConnection 仅由可信桌面 bootstrap 或显式 WebUI 授权提供。 */
/** @typedef {{ requestId?: string, signal?: AbortSignal }} CallOptions requestId 由 client.createCommandId() 分配，用于同页面的传输重试，与交互 requestId 和 TurnOptions.requestId 分开。 */

/** @typedef {{menuOnly:boolean,startHidden:boolean,release:boolean,login:boolean|null,needsApproval:boolean}} BackgroundState 登录项为 null 时不支持在本构建中注册。 */
