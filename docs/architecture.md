# 目录与开发约定

## 运行环境

业务通信统一使用 HTTP/WebSocket。Electron 的 main 装配正式 Node 后端，桌面内部入口只监听 `127.0.0.1`。用户开启[网页访问](device-pairing.md)后，另行监听浏览器及原生客户端端口。两种前端共用 `backend/client.js` 和应用组件，网页在设备登录成功后才装配浏览器宿主。

preload 通过 [dsakikoHost](../src/preload/index.js) 提供连接信息、文件选择、窗口管理、偏好、反馈、更新和存储管理等 IPC 接口。主进程验证调用来自当前主窗口顶层页面。渲染层只有 [Electron 适配器](../src/renderer/src/host/electron.js) 接触这个桥，页面统一使用 [PlatformHost 与 AssetTransfer](platform-host.md)。

界面偏好归当前桌面安装所有。渲染进程启动时通过 IPC 读取一份，修改时先更新内存，再由 [主进程](../src/main/ui-preferences.js) 逐项校验、串行合并，写入 `appDataRoot/ui-preferences.json`。例如 `navigation` 记录最后打开的角色、聊天和页签。聊天存档不携带它，其他设备也不订阅它。当前桌面只连接本机一个后端。浏览器将导航、最近模型和文字草稿按稳定的后端身份隔离，保存在当前站点的本地存储或页面会话中。

- main 可以导入 backend、server 和 shared。
- preload 可以导入 shared，并使用受限的 Electron 能力。
- backend 不导入 Electron、React 或前端代码。
- renderer 不运行导入 Electron、Node、main、preload 或 backend 的实现；JSDoc 类型引用不产生运行时依赖。
- shared 的运行时代码不导入 Electron、Node、React 或其他层的实现。

preload 构建为独立 CommonJS 文件，窗口启用 contextIsolation 和 sandbox，禁用 nodeIntegration。页面不能自行打开新窗口或跳转到其他页面。业务后端随 Electron 退出关闭，不要求退出后仍在后台运行。

## 模块位置

| 目录或入口                            | 当前职责                                          |
| ------------------------------------- | ------------------------------------------------- |
| backend/create-core-backend.js        | 正式模块装配与提醒扫描、关闭生命周期              |
| backend/core                          | 公共文件工具、快照通知、固定默认值与输入校验      |
| backend/conversation                  | 对话运行状态、受理、历史、保存、async 结果和提醒  |
| backend/performance                   | 无客户端也推进的演出计划，不区分前后台            |
| backend/characters                    | 角色、角色人格与对话者身份目录                    |
| backend/llm                           | 固定 Nunjucks 模板、模型请求和工具循环            |
| backend/settings                      | 共享设置、模型连接及后端私有凭据                  |
| backend/onboarding、backend/setup     | 初始化、旧版导入、资源计划与持久任务              |
| backend/notices                       | 连接与语音就绪通知、来源核对、持久关闭及去重      |
| backend/storage                       | 原子存档索引、不可变版本文件、归档导入导出        |
| backend/resources                     | 受管理资源与引用交接                              |
| backend/speech                        | 正式语音接口及 Python 协议适配器                  |
| server                                | 鉴权 HTTP/WS、命令去重与短期资源读取              |
| shared                                | 可跨环境使用的数据契约和问题异常                  |
| main/windows、main/processes          | 窗口与 Python 子进程生命周期                      |
| renderer/src/host                     | 平台能力、文件传输与 Electron 适配                |
| renderer/src/backend                  | Electron/WebUI 共用的业务封装、订阅恢复和快照容器 |
| renderer/src/performance/interface.js | 本客户端跟随、回放、字幕进度与音量                |
| python/speech                         | 唯一语音调度器、推理执行与模型资源预算            |

其他尚未实现的接口声明继续保留，具体边界见 [后端实现说明](backend-implementation.md)。不要根据存在接口文件就推断模块已实现。

`renderer/src/app/App.jsx` 装配应用级 `features/setup/SetupFlow`，按后端初始化阶段恢复欢迎页或资源准备页。该模块持有任务身份、完整快照订阅、资源选择与命令受理；卸载只关闭连接，不取消后台任务。资源页面组合 shadcn/ui Button、Checkbox、Progress，下载字节、安装状态与功能就绪分别表达。`features/onboarding/CharacterPreview` 封装只读模型生命周期，`host/platform.js` 提供当前页面绑定的宿主，`performance/live2d-preview.js` 负责绘制、鼠标追踪和释放。`App` 在稳定的公共容器中挂载舞台，欢迎页、资源选择与下载页共用同一实例，延续所选角色与鼠标追踪；页面只提供右侧内容，参考宽度变化仅更新构图。

桌面 HTTP/WS 票据仅在宿主明确允许 `null` 和 `file://` 时归一化 Electron 文件页面的来源差异（fetch 也可能不发送 Origin）；仍要求 Bearer 票据申请、单次使用及普通网页来源精确匹配。

## 生命周期与维护

Conversation 是每个 Chat 的唯一运行时修改所有者。运行材料在受理时固定，页面切换和断线不决定生成是否存活。后端 Performance 只确认计划进度；实际音频、模型实例、回放与音量属于各客户端。

桌面和手机同时修改同一段对话时，哪些操作可以合并、哪些需要重新确认，见[多客户端细粒度并发控制与三方比较](multi-client-concurrency.md)。文中区分了当前实现和拟议规则。

Notices 从 Onboarding、ResourceSetup 等模块的持久业务结果生成通知，在应用数据目录 `notices.json` 保存稳定顺序与关闭证据。前端只通过 `notices.list()`、`notices.dismiss(id)` 和 WS `topic: 'notices'` 读取／确认完整快照，不发布任意通知。启动、业务变化和周期维护补齐通知；通知存储失败不回滚已完成业务。下载进度仍由 Setup 快照提供，展示文案和卡片展开状态仍由前端持有。

普通业务方法返回数据，不透传后端实例给页面。需要跨层访问时注入窄能力；不为单纯转发重复建立第二套业务实现。核心数据结构使用中文 JSDoc `@typedef`，公开入口说明参数和返回值，内部关键位置解释去重、时序、取消和资源所有权。

原型业务后端已经移除。串行队列与 JSON 工具迁入 `backend/core/files.js`；Python 传输整理为 `backend/speech/python-transport.js`；通用错误与旧桌面协议分离到 `shared/problems.js`。旧 `JsonStore`、扁平对话实现和演出 IPC 代理不再保留。

## 验证与构建

`tests/core` 验证正式接口与传输，`tests/integration` 保留仍存在的显示层和草稿回归。`tests/e2e/host.test.js` 启动构建后的 Electron 验证宿主 bootstrap、renderer 发起 HTTP 请求以及退出清理，不以旧页面功能作为通过条件。默认 `pnpm test` 不启动图形界面。

日常运行 `pnpm test:smoke`。它会构建应用，在隐藏的 Electron 窗口里运行页面、preload 和 IPC，用 Chromium 模拟页面焦点并静音。单独运行 `pnpm exec vitest run --config vitest.e2e.config.js tests/e2e/welcome.test.js` 也默认在后台运行，使用已有构建。Linux 仍需图形会话或虚拟显示器。

[测试启动器](../tests/e2e/electron.js) 在 Electron 创建窗口前加载[后台窗口脚本](../tests/e2e/quiet-electron.cjs)。macOS 禁止测试应用激活。窗口的显示、隐藏和聚焦请求由脚本记录，按应用约定发出可见性事件。启动和退出时另查实际窗口可见性和焦点，测试过程中监听激活和聚焦事件。需要系统对话框的测试要预置返回值。引导和主页使用[共用测试宿主](../tests/e2e/renderer-host.cjs)，各自保留临时数据目录与独立进程，覆盖退出、重启及数据恢复。新增测试统一使用测试启动器，窗口创建时需设为 `show: false`。

需要验证真实的单实例唤起、关闭后重新显示、窗口焦点、macOS 停靠开发者工具或 Windows 全屏时，显式运行 `pnpm test:smoke:native`。它只打开宿主与欢迎页两组测试。调试其他场景时可以单次设置环境变量 `DSAKIKO_E2E_VISIBLE=1`。这些前台操作可能中断输入法组合，不要长期设置该变量。

electron-vite 分别构建 main、preload 和 renderer，输出到 out。固定 Nunjucks 模板复制到构建资源目录；用户数据、大型模型与运行日志位于安装目录外。Python 解释器、工作目录和资源目录由宿主显式提供，不依赖父仓库隐式导入。安装包及不同设备上的真实推理需另行验收。

应用数据、资源库、缓存的分类与统一资源访问见[数据目录与统一资源访问设计](data-directories-and-resources.md)。现有 [StorageSpace](../src/main/storage-space.js) 在桌面主进程汇总业务资源、Chromium 会话缓存和应用本体的占用，页面通过 IPC 查看统计或发起清理。后续拆分时，业务资源的统计与清理可迁入后端，应用本体、浏览器缓存和打开本机目录仍由宿主管理。
