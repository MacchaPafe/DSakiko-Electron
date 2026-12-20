/** @typedef {Pick<Storage, 'getItem' | 'setItem'> & {saveItem?:(key:string,value:string)=>Promise<void>}} PreferenceStore 同步读取本地镜像，宿主负责持久化。 */
/** @typedef {{visible:boolean, foreground:boolean}} LifecycleState 前台还要求当前页面获得焦点。 */
/**
 * @typedef {object} WindowControls
 * @property {(listener:()=>void)=>()=>void} subscribe 观察标题栏变化。
 * @property {()=>'system'|'left'|'right'|undefined} getPlacement 当前窗口按钮保留区域。
 * @property {import('../../../shared/contracts/api.js').DesktopHost['getBackgroundSettings']} getBackgroundSettings 后台偏好。
 * @property {import('../../../shared/contracts/api.js').DesktopHost['setBackgroundSetting']} setBackgroundSetting 更新后台偏好。
 * @property {import('../../../shared/contracts/api.js').DesktopHost['onOpenDevices']} onOpenDevices 处理原生菜单。
 * @property {(canRelease:()=>boolean)=>()=>void} onPrepareRelease 仅在没有未提交操作时允许释放。
 * @property {()=>Promise<{kind:'configurable'|'keep-running'|'quit',behavior?:'quit'|'tray'|null}>} getClosePolicy 当前关闭策略。
 * @property {(value:'tray'|'quit')=>Promise<'tray'|'quit'>} setCloseBehavior 仅在可配置时使用。
 */
/** @typedef {import('../../../main/updates/controller.js').UpdateSnapshot} UpdateSnapshot */
/** @typedef {{run:(action:'state'|'check'|'install')=>Promise<{result?:UpdateSnapshot,problem?:{message:string}}>,subscribe:(listener:(state:UpdateSnapshot)=>void)=>()=>void}} Updates 当前设备的应用更新。 */
/**
 * @typedef {object} Feedback
 * @property {()=>Promise<{id:string,operation:string,count:number,summary?:string}[]>} list 未关闭的故障卡片。
 * @property {(id:string)=>Promise<void>} copyId 复制错误编号。
 * @property {(id:string)=>Promise<void>} dismiss 关闭卡片。
 * @property {(id?:string)=>Promise<boolean>} exportLogs 保存日志包。
 * @property {()=>Promise<void>} [openFolder] 打开日志目录。
 * @property {(error:{operation:string,name:string,stack:string,cause?:object})=>Promise<unknown>} report 收集前端错误。
 * @property {(listener:()=>void)=>()=>void} subscribe 观察卡片变化。
 */
/**
 * @typedef {object} LocalAdministration
 * @property {import('../../../shared/contracts/api.js').DesktopHost['androidDownloads']} [androidDownloads] 桌面端获取公开的手机安装包。
 * @property {import('../../../shared/contracts/api.js').DesktopHost['manageDevices']} [devices] 后端所在电脑管理配对。
 * @property {{overview:()=>Promise<object[]>, characterUsage:()=>Promise<Record<string,object>>,previewCleanup:()=>Promise<object[]>,clean:(ids:string[])=>Promise<object[]>}} [storage] 当前安装的存储统计与清理。
 * @property {()=>Promise<{sourceId:string,name:string}|null>} [selectLegacyDirectory] 选择旧版数据源。
 * @property {()=>Promise<{result?:object,problem?:object}>} [selectVertexAccount] 授权导入服务账号。
 * @property {(action:string,id?:string)=>Promise<{result?:unknown,problem?:object}>} [chatGPTAccount] 管理订阅账号。
 */
/**
 * @typedef {object} PlatformHost 每个页面在入口选择一次宿主。后端相关存储由宿主预先限定到当前安装实例。
 * @property {{connect:()=>Promise<import('../backend/client.js').BackendClient>}} connection 每次连接由调用方负责关闭。
 * @property {{getState:()=>LifecycleState, subscribe:(listener:(state:LifecycleState)=>void)=>()=>void}} lifecycle 订阅立即交付当前状态，返回取消函数。
 * @property {{load:()=>Promise<void>,device:PreferenceStore,backend:PreferenceStore}} preferences 显示偏好与当前后端导航。
 * @property {Pick<Storage,'getItem'|'setItem'|'removeItem'>|null} session 当前后端的页面会话，禁用存储时可为空。
 * @property {Pick<Storage,'getItem'|'setItem'|'removeItem'>|null} cache 可重建的本机缓存。
 * @property {ReturnType<typeof import('./resource-cache.js').createResourceCache>} [resourceCache] 当前后端的可重建二进制文件与设备容量设置。
 * @property {import('./asset-transfer.js').PlatformFiles} files 文件交互与本机直传优化。
 * @property {{openExternal?:(url:string)=>Promise<void>,openProviderKeyPage:(id:string)=>Promise<void>}} links 外部链接。
 * @property {{writeText:(text:string)=>Promise<void>}} clipboard 剪贴板。
 * @property {{requestMicrophone:()=>Promise<MediaStream>}} [media] 录音授权。
 * @property {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} [drafts] 本机持久化输入和阅读位置，已按电脑身份隔离。
 * @property {{get:()=>boolean,subscribe:Function,set:Function,settings:Function,completed:Function}} [alerts] 仅后台在线回复提醒。
 * @property {{name:string,disconnect:()=>void,webviewVersion?:string,legacy?:boolean,Updates?:Function,retained?:boolean,offline?:boolean,problem?:string,Menu?:Function,reconnect?:()=>Promise<void>}} [computer] 当前连接的电脑。
 * @property {ReturnType<typeof import('../android/stage-library.js').createStageLibrary> & {Storage:Function,Status:Function,Looks:Function,history:ReturnType<typeof import('../android/phone-history.js').createPhoneHistory>}} [offline] APK 独有的离线资源管理。
 * @property {'meta'|'ctrl'} shortcutModifier 主快捷键。
 * @property {()=>()=>void} [enterStoryDisplay] 可选的横屏全屏请求。退出剧情或卸载时调用返回的恢复函数，宿主负责处理申请尚未完成的情况。
 * @property {{kind:'application'|'page',run:()=>Promise<void>}} [restart] 桌面应用正常退出后重启，开发服务器和浏览器仅重载页面。
 * @property {WindowControls} [windowControls] 桌面标题栏和关闭策略。
 * @property {Updates} [updates] 本机应用更新。
 * @property {Feedback} [feedback] 本机反馈。
 * @property {LocalAdministration} [localAdministration] 同机管理入口。
 */

/** @type {PlatformHost | undefined} */
let current

/** @param {PlatformHost} host 当前页面唯一宿主。 @returns {void} 在挂载应用前完成装配。 */
export function installPlatformHost(host) {
  if (current && current !== host) throw new Error('当前页面已绑定宿主。')
  current = host
}

/** @returns {PlatformHost} 已完成装配的宿主。 */
export function platformHost() {
  if (!current) throw new Error('尚未初始化应用宿主。')
  return current
}

/** @returns {PlatformHost|undefined} 允许独立运行的控制器和启动期错误上报按需使用。 */
export function optionalPlatform() {
  return current
}
