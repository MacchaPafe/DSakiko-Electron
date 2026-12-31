# 开发者诊断模式与工具验证方案

方案编写于 2026-11-28。实现状态与验收入口见第 8、9 节。本文是 Electron 客户端开发者诊断能力的技术与交互设计方案，用于验证日常简短对话和常规 E2E 很少触达、但对稳定性与成本至关重要的链路（如 Prompt 缓存命中率、14 个内置工具的全链路表现、格式修复与协议回传等）。

## 1 设计目标与边界

程序内诊断用于观察真实 UI、后端状态机及模型请求。程序外 CLI 用于批量评测真实模型对 Prompt 和工具定义的理解。后续两者共用一份真实模型剧本定义，整体遵守 [目录与开发约定](architecture.md) 和 [界面与交互设计约定](design/ui-interaction-guidelines.md)。

### 1.1 首版交付范围

- **公开发行包（稳定版和预发布版）**包含默认关闭的开发者模式、每步 Token 统计，以及按会话开启的请求快照查看和 JSON 导出。
- **本地开发和独立测试构建**提供 Fake Protocol Server。首版只实现非流式 Chat Completions 和一个 `format_repair` 剧本，通过真实应用发送、真实 HTTP 和真实工具执行验证请求回传、用量、格式修复与副作用幂等性。同一测试服务提供可配置的延迟和 HTTP 错误响应，用于验证取消与重试。
- `$` 命令面板、前缀对比、14 个工具的完整剧本覆盖、SSE / Responses、真实模型剧本 UI 和收费模型 CLI 均按第 8 节后续落地。CLI 放在 `scripts/manual/`，通过 `--run-live` 显式启动。

公开发行包在构建时排除 Fake 服务、路由、控制台和夹具。独立测试构建使用单独的产物，现有候选发布流程会直接发布其候选产物，因此公开候选包遵守公开发行包的边界。两种构建均复用现有界面组件，Fake 服务只使用 `node:http` 等内置模块。体积预算和验收方式见第 9 节。

## 2 解锁入口、设置页与 `$` 命令面板

### 2.1 无需环境变量的解锁方式

- 在 **设置 → 应用 → 程序更新 → 关于**（`src/renderer/src/features/settings/ApplicationUpdate.jsx`）的版本号文本上，连续点击 **5 次**解锁开发者模式。
- 第 3、4 次点击时展示轻提示（如“再点击 2 次开启开发者模式”），达到 5 次后开启并持久化到设置（如 `settings.diagnostics.enabled`）。
- 本地开发和独立测试构建可用环境变量（如 `DSAKIKO_DEV_DIAGNOSTICS=1`）开启本次运行的开发者模式。会话快照仍需单独开启，Fake 功能由构建配置决定。

### 2.2 设置页「开发者诊断」分组

开发者模式开启后，`SettingsPanel` 左侧新增 **「开发者诊断」** 分组，遵守 Electron 单层模态约定。

- **公开发行包**提供开发者模式总开关，以及在对话记录中显示缓存率与 Token 摘要的选项。**「采集本会话的请求快照」**与本会话诊断查看入口挂在对话工具栏新增的诊断图标中（仅开发者模式开启时显示），切换会话时按目标会话各自的开关状态显示。
- **本地开发和独立测试构建**另提供 Fake 服务启停、实际监听地址和剧本选择。**「新建并打开诊断会话」**按需启动服务，并绑定所选剧本和对应模型。也可以在设置页将剧本应用到已有诊断会话，或从会话输入框上方直接切换。
- **真实模型剧本库**和 `$` 面板开关随开发者模式显示。剧本可按名称、场景或工具搜索，支持复制、填入、准备测试文件和新建真实模型诊断对话。

### 2.3 对话框 `$` 开发者命令面板

为与普通用户使用的 `/` 命令完全隔离，开发者命令统一使用 **`$`** 前缀：

- **未开启开发者模式时**：`$` 不做任何拦截或补全，按普通文本发送。
- **开启开发者模式后**：行首输入 `$` 弹出独立的开发者命令面板，复用现有命令面板的搜索、方向键移动与回车确认交互；支持 `$$` 转义以发送字面 `$`。
- **保持无参设计**：命令栏不引入复杂的命令行参数解析，全部命令均为无参选中即执行，或搜索具体剧本名直接触发：
  - `$snapshot`：打开当前对话的请求快照查看器（默认定位到最近一轮）。
  - `$export`：打开当前对话最近一轮的 JSON 导出预览，沿用查看器的导出规则。
  - Fake 剧本快捷项（如 `$repair`）仅在测试构建的诊断会话中可用。选择后填入普通测试消息，并仅覆盖本会话下一次手动发送所用的剧本。
  - 真实模型剧本快捷项：选中后仅**填入输入框**（不自动发送），由开发者确认当前模型与连接后再发送，避免误产生费用。

## 3 缓存率与单步（Step）Token 诊断

### 3.1 后端采集与归一化

目前 [LLM 生成循环](../src/backend/llm/interface.js) 只把最后一次生成的 Token 用量返回给会话。一个 **Step** 对应一次应用层模型调用，按阶段标为 `generation`、`tool-followup`、`format-repair` 或 `summary`。同一 Step 的 HTTP 重试记为多个 attempt，记录实际尝试次数和各次结果。Step 耗时从发起模型调用到返回、取消或失败，包含该 Step 的网络重试和等待时间。取消或失败仍保留已采集的统计，缺失的用量显示为未知。

会话层在开始准备请求时分配诊断运行 ID，等 Turn 创建后再关联。自动摘要归到触发它的这次运行，即使它发生在分配 `turnId` 之前。手动摘要作为该会话的独立运行。重试或重生成拥有各自的诊断运行，避免同一会话内的记录相互覆盖。普通聊天存档继续沿用现有数据结构。

单步统计结构（示例）：

```js
/**
 * @typedef {Object} DiagnosticStepUsage
 * @property {number} stepIndex 从 1 开始的模型调用序号
 * @property {'generation' | 'tool-followup' | 'format-repair' | 'summary'} phase 请求阶段
 * @property {'completed' | 'failed' | 'cancelled'} status 该步结束状态
 * @property {number} attempts 实际发出的模型 HTTP 请求次数
 * @property {number} durationMs 模型调用耗时（毫秒）
 * @property {number | null} inputTokens 输入总 Token
 * @property {number | null} outputTokens 输出总 Token
 * @property {number | null} reasoningTokens 推理/思考 Token
 * @property {'content_filter' | 'content_exists_risk' | null} safetySignal 明确的服务端限制标记，与本地是否采纳台词无关。
 * @property {number | null} httpStatus 本步最后一次 HTTP 尝试的响应状态，未收到响应时为空。
 * @property {number | null} safetyTokens 已计入输出的审核 Token，未上报时为 null。
 * @property {number | null} cacheReadTokens 命中缓存的输入 Token
 * @property {number | null} cacheWriteTokens 新写入缓存的输入 Token
 * @property {number | null} cacheHitRate 命中率（0–1），总输入无效或缓存读取字段未知时为 null
 * @property {boolean} cacheReported 服务端是否明确返回了有效的缓存读取 Token 数
 */
```

从 `response.usage.raw` 或适配器提供的原始用量元数据确认缓存字段，只有存在有效的缓存读取数值时才设置 `cacheReported: true`。SDK 可能为缺失字段填 `0`，也可能保留归一化层未识别的厂商字段，因此 `inputTokenDetails.cacheReadTokens` 不能单独证明服务端上报。命中率用 `cacheReadTokens / inputTokens`，只在总输入为正数且读取数在 `0` 到总输入之间时计算。读数明确为 `0` 且总输入有效时显示 `0%`。读取字段缺失或不可识别时显示「服务端未提供」，已知读数但总量不足以计算时显示「命中率不可计算」。缺失的用量保留 `null`。

| 协议 / 厂商                               | 原始缓存读取字段                                                             | 原始缓存写入字段              | 输入总量口径                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| DeepSeek (`chat-completions`)             | `prompt_cache_hit_tokens`，兼容 `prompt_tokens_details.cached_tokens`        | `null`                        | `prompt_tokens`，可用 hit + miss 核对                                   |
| OpenAI (`responses` / `chat-completions`) | `input_tokens_details.cached_tokens` / `prompt_tokens_details.cached_tokens` | `null`                        | `input_tokens` / `prompt_tokens`                                        |
| Anthropic (`anthropic-messages`)          | `cache_read_input_tokens`                                                    | `cache_creation_input_tokens` | 优先用 SDK 归一化总量，原始字段回退时用未缓存输入 + 缓存读取 + 缓存写入 |
| Google (`google-generative-ai`)           | `usageMetadata.cachedContentTokenCount`（SDK 原始 usage 可能已展开该层）     | `null`                        | `promptTokenCount`                                                      |
| 其他兼容端点                              | 适配器明确支持并有用例覆盖的原始字段                                         | 按已知协议语义读取            | 按已知协议语义读取                                                      |

字段语义见 [DeepSeek 缓存用量](https://api-docs.deepseek.com/guides/kv_cache/) 和 [Anthropic 输入总量计算](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#tracking-cache-performance)。

### 3.2 界面展示

- **历史记录卡片（`HistoryTurn`）**显示该轮**首个生成 Step**的缓存率及输入、输出 Token，另显示本轮对话生成步数。工具续答、格式修复及摘要的用量各自在详情展示。示例为 `首步缓存 84% (2,100 / 2,500) · 首步输出 312（含审核 53） · 2 步`。
- **详情视图**按 Step 展示阶段、状态、耗时、尝试次数，以及输入、读取、写入、输出、推理和审核 Token。卡片可显示「查看快照」入口，快照过期后仍可查看当前进程内留存的轻量统计。旧轮次无采集数据时显示「未采集」。
- **定位受限请求**。开发者模式在聊天记录与诊断列表中标出异常步骤，点击后默认选中首个带服务端限制标记的步骤，若无则定位首次请求失败。轮号按当前聊天记录顺序计算，已替换的旧轮次只显示运行信息。完整台词可正常采纳并保留 `content_filter` 标记。只有 DeepSeek 明确报告 `400 Content Exists Risk` 时才标记为请求拦截，普通 HTTP 错误只显示状态码。无需开启正文快照，导出包含步骤号、限制标记与最后一次尝试的 HTTP 状态。
- **审核用量**读取服务端返回的 `usage.completion_tokens_details.safety_tokens` 或 `usage.output_tokens_details.safety_tokens`，轻量统计及导出字段为 `safetyTokens`，无需开启完整快照。审核 Token 已含在输出中。明确上报零时显示 0，未上报时详情显示「—」，历史卡片省略该项。
- 本会话近期统计仅覆盖内存中保留的对话调用。首轮生成、工具续答和格式纠正按步骤分别统计，不含摘要。分母是上报有效审核用量的步骤数，分子是其中审核 Token 大于零的步骤数。审核用量无法说明是否发生拦截。
- 首版记录模型或连接变化、历史编辑或摘要、工具声明或允许名单变化，以及格式修复等已知事件。前缀比较在后续提供，用来定位结构变化。

## 4 请求 / Prompt 快照查看与导出（Request Inspector）

### 4.1 采集、存储与脱敏

- **采集开关**。开发者模式开启后才采集轻量 Step 统计。完整请求快照需按会话另行开启，仅采集开启后发起的请求。开关随应用重启复位。关闭会话采集时清除其请求快照，删除会话时清除其统计和快照，关闭开发者模式或退出应用时清空全部诊断缓冲。已在途请求的回调需检查会话开关和采集代次，避免清空后写回。诊断数据只存后端内存，不进入聊天存档、便携归档、常规日志或崩溃上报。
- **容量上限**。每个会话最多保留最近 20 个诊断运行及 40 个 Step，包括未创建 Turn 的失败和独立手动摘要。单 Step 的完整快照最多 256 KiB，含该步保留的 HTTP 尝试和 Prompt 内容。请求快照在全应用最多保留 16 MiB，按保留内容的 UTF-8 字节计数，达到上限时从最旧的快照开始淘汰。轻量统计在全应用最多保留 512 Step。超长字段在采集时裁剪并标明省略位置和原因。UI 按选中的 Step 读取正文，避免通过会话推送传输整段缓存。
- **采集边界**。在逻辑消息组装后记录 **「组装后的 Prompt」**。传输采集位于 AI SDK 序列化和厂商适配器改写之后、底层 `fetch` 发出请求之前。按 HTTP attempt 保留实际请求的 JSON 结构、正文 UTF-8 字节数、原始序列化正文的 SHA-256 和各顶层字段的摘要。对于带 `messages` 数组的协议，逐条消息也独立计算摘要。DeepSeek 的原生工具和 `latest_reminder` 也记录在这一步。逐消息摘要可用于定位跨轮回放时最先发生变化的消息，工具等字段可用各自的摘要比较。
- **响应采集**。记录状态码和允许名单内的响应头（包括服务端请求 ID），以及 SDK 消费的 JSON 正文或解析后的 SSE 事件。JSON 正文最多缓冲 128 KiB，完整且可解析时才保留结构。SSE 同时保留开头和结尾，最多保留 120 个事件及约 128 KiB 事件正文，便于检查常在流尾上报的用量。响应元数据标记读取的字节数、正文是否完整以及有无截断。入库时继续对请求和响应应用脱敏及单步容量限制，导出时须勾选包含正文。SDK 提取的用量、结束原因、警告与工具调用摘要仍单独保留。
- **脱敏规则**。采集时排除鉴权头、Cookie、API Key、`credentialScope`、临时票据、推理签名或密文。请求地址省略用户信息、查询及片段，签名 URL 一并去除。附件可保留类型、大小等元数据，内联二进制、Base64 内容和上传凭据在入缓冲前丢弃。对已知凭据值进行遮盖。聊天、Prompt 和工具输出等自由文本仍可能包含私人信息，复制和导出均使用下面的预览规则。
- **复制与导出**。查看器提供 **「复制 JSON」** 和 **「导出 JSON」**。预览默认只含结构、统计及允许的元数据，显式勾选后才包含截断、脱敏后的 Prompt、消息及工具内容，并在确认前显示将要写出的内容与敏感提示。Electron 主进程通过原生保存对话框写出 JSON，沿用受校验的宿主 IPC 边界。后续 `$export` 复用同一预览。
- **导出范围**。默认导出当前选中的运行，沿用 `schemaVersion: 1` 和顶层 `run` 字段。选择「整个会话」可将会话缓冲中仍保留的全部诊断运行按发生顺序导出到一个文件，使用 `schemaVersion: 2`、顶层 `chatId` 和 `runs` 数组。未采集或已淘汰快照的步骤可导出仍在缓冲中的统计。

### 4.2 视图结构

首版在单层浮窗中选择诊断运行和 Step，提供三个分段：

1. **组装概览**。展示连接名称、模型 ID、协议、思考参数、已声明及实际允许的工具、世界书命中、上下文预算估算和 Step 用量。选择步骤后还可查看本轮持续配置的发送方式、实际发送项、完整发送原因，以及该步追加的演出更新。这些项目名称随统计导出，无需开启正文采集。
2. **组装后的 Prompt**。展示渲染完成的 System Prompt、`runtime_controls` 及顺序排列的消息块，支持折叠。复制正文时使用含正文的导出确认。
3. **出站请求（已裁剪、脱敏）**。展示每次 HTTP 尝试发送的请求结构和收到的响应，以及 SDK 提取的 `usage`、`finishReason`、`warnings` 和工具调用摘要。

**「前缀对比」**中，「相邻出站请求」跟随当前选中的运行、Step 和 HTTP 尝试。开启完整快照后，它用发送时计算的 SHA-256 对比消息和其他请求体字段，并显示两次服务端上报的缓存命中 token 数及增减。工具回传、重试和跨轮提醒都与紧前的一次实际请求比对。快照缺失、摘要被裁剪或模型切换时会说明原因。完整 JSON 导出在 `outbound.attempts[].comparison` 保留这组结果。

同页的「最近两次生成的首步」按同连接、模型和协议比较两次生成的组装快照，显示系统消息、工具声明和消息块的首处可见差异。

## 5 内置 Fake Protocol Server

### 5.1 运行方式与连接管理

- **启动**。新建 Fake 诊断会话时按需启动服务，也可以在开发者诊断设置中手动启动。服务通过 `node:http` 监听 `127.0.0.1`，端口由系统分配。监听成功后显示实际地址，为本次服务实例生成临时凭据，并在诊断会话的模型选择器中提供临时连接。
- **运行**。临时连接绑定当前 Fake 服务实例、实际端口和临时凭据。请求发出前由后端再次校验，且禁止随 HTTP 重定向换地址。测试会话可保存诊断标记、普通消息和工具结果。临时端点、连接凭据及剧本均驻留在内存。Fake 服务模拟协议响应，工具沿用后端权限和诊断会话的工作区。
- **停止和重启**。主动停止、关闭开发者模式或退出应用时，撤销凭据和临时连接，清除剧本，并终止该实例的在途请求。继续使用已有 Fake 会话时需要重新启动服务并选择剧本。失效的临时连接会拒绝发送，禁止回退到其他模型。

### 5.2 协议与剧本触发

- `fake-chat-completions` 提供 Chat Completions JSON 及 `slow_stream` 的 SSE。慢速剧本在发出首块后可手动停止，也可配置服务端主动断开。`fake-responses` 调用独立的 `/v1/responses`，验证函数调用、结果回传和用量。普通连接仍沿用各自的生成路径。
- 按会话设置持续剧本。每次手动发送均从头运行所选剧本；本轮有 `$` 命令配置的一次性覆盖时优先使用覆盖剧本，受理后恢复会话剧本。重试、工具回传和格式修复沿用本轮剧本，异步回传沿用触发它的原轮次。
- 剧本 ID 作为仅 Fake 服务可用的诊断元数据传递，用户输入保持普通消息文本。`$` 面板复用同一触发方式。

### 5.3 剧本清单与覆盖目标

以下离线剧本覆盖 14 个内置工具及故障路径。天气、搜索和网页读取使用固定夹具，提醒使用本机时钟以触发真实调度。工具执行、参数校验和结果回传仍走正式业务接口。选择 `fake-responses` 后可另运行 `responses` 剧本。

| 分类       | 剧本 ID                 | 测试内容与预期验证点                                                                                                                                                                  |
| ---------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 交互与演出 | `ask_user`              | 调用 `ask_user`（带候选项），验证选项选择、自由输入、主动跳过、1–9 快捷键及后续自动续答                                                                                               |
| 交互与演出 | `start_lottery`         | 调用 `start_lottery`，验证抽签卡片、2 秒揭晓动画（及减少动态效果模式）、重复点击幂等、重启恢复与自动交付                                                                              |
| 交互与演出 | `live2d_chain`          | 第 1 步调用 `fetch_all_live2d_models`，第 2 步根据结果调用 `change_character_live2d`，第 3 步输出带情绪/动作的台词                                                                    |
| 交互与演出 | `reminder`              | 先调 `get_current_datetime`，再调 `create_reminder` 设定短时间（如 10 秒）后到期提醒，验证提醒触发与队列交付                                                                          |
| 文件与信息 | `file_roundtrip`        | 串联 `list_directory` → `read_file_content` → `grep_search_in_file` → `export_document`，验证工作区读写与下载卡片                                                                     |
| 文件与信息 | `system_info`           | 一次模型响应声明 `get_current_datetime`、`get_system_hardware_status`、`get_weather`，验证后端逐个执行，下一步统一回传结果                                                            |
| 文件与信息 | `web_lookup`            | `web_search` 后按返回 URL 调用 `read_url`，验证链接、分页及结果回传，使用固定网络响应                                                                                                 |
| 边界与故障 | `disabled_tool`         | 故意调用当前对话已禁用的工具，验证后端拦截并返回 `tool_disabled`、无副作用且继续生成                                                                                                  |
| 边界与故障 | `format_repair`（首版） | 在新建诊断会话的工作区执行一次 `export_document`，确认工具结果进入下一次 HTTP 请求。随后返回破损台词，再修复为合法台词。断言工具只执行一次，三步分别覆盖缓存字段缺失、明确为 0 和正数 |
| 边界与故障 | `max_steps`             | 连续返回工具调用直到触发 `maxSteps` 上限，验证优雅终止与错误呈现                                                                                                                      |
| 边界与故障 | `slow_stream`           | 客户端支持 SSE 后，验证流式输出期间的手动停止和请求取消                                                                                                                               |
| 边界与故障 | `http_error`            | 扩充首版的延迟、429 和 500 响应，用稳定夹具验证不同阶段的取消、错误提示和重试                                                                                                         |
| 边界与故障 | `cache_sim`             | 通用兼容连接返回 `prompt_tokens_details.cached_tokens`，覆盖缺失、明确为 0 和正数三种情况。DeepSeek 专用字段由对应适配器的协议用例覆盖                                                |

## 6 共享真实模型剧本库（应用内 + CLI 复用）

Fake Server 覆盖“真实前端 + 真实后端 + 确定性响应”；而验证真实 LLM 对工具定义和 Prompt 是否易于理解，则需要结合真实模型进行测试。本方案用一份共享剧本定义（`src/shared/diagnostic-scenarios.js`）同时支撑**应用内真实存档实测**与**命令行无头批量评测**。

### 6.1 共享剧本数据结构

```js
/**
 * @typedef {Object} DiagnosticScenario
 * @property {string} id 唯一标识
 * @property {string} title 中文标题
 * @property {string} description 测试目标说明
 * @property {string[]} targetTools 期望覆盖的内置工具名称
 * @property {{ filename: string, bytes: number[] }[]} [workspaceFiles] 可选前置测试文件及原始字节
 * @property {{ enabled?: string[], disabled?: string[] }} [toolHint] 建议的工具开关状态
 * @property {{ prompt: string, toolHint?: object }[]} steps 按顺序执行的用户消息及本轮工具调整
 */
```

首批代表性剧本：

1. **文件编码与文档整理**：工作区预置 GBK / 歧义编码文本，要求模型读取内容、搜索关键词并用 `export_document` 导出整理结果。
2. **天气判断与条件提醒**：查询指定城市天气，并要求模型根据条件计算时间后调用 `create_reminder`。
3. **角色换装与互动**：让角色根据当下情境挑选合适服装换上（`fetch_all_live2d_models` → `change_character_live2d`），再发起一次抽签或向用户提问。
4. **禁用工具克制**：关闭某个工具并在对话中自然诱使其使用，观察模型收到 `tool_disabled` 后能否礼貌说明限制而不死循环重试。
5. **多轮缓存健康度**：连续 3 轮自然对话（中间夹一次工具调用与一次工具开关变化），观察各步真实缓存命中率。

### 6.2 应用内用法（真实前端 + 真实后端 + 真实存档 + 真实 LLM）

- **复制与一键填入**：在「开发者诊断」页或 `$` 面板选中剧本，可一键 **「复制」** 或 **「填入输入框」**（不自动发送），直接在当前真实对话中实测。
- **准备测试文件**：带有 `workspaceFiles` 的剧本提供 **「准备测试文件」** 按钮，通过现有工作区导入流程写入当前对话 workspace，无需手工制作和上传文件。
- **在新建诊断对话中测试**：在真实存档中创建一条标题带 `[诊断]` 前缀的普通对话，沿用当前角色与真实连接，自动准备好前置测试文件和建议工具开关，切换过去并填入第 1 步话术。既能体验完整真实界面与存档，又不污染日常聊天，测完可直接删除。
- **多轮步进提示**：选中多步剧本后，界面提供轻量的步骤提示条（如 `步骤 1 / 3` + **「填入下一步」**），方便边看 Live2D 演出、边点抽签或提问卡片、边核对每轮缓存率与快照。

### 6.3 程序外 CLI 用法（无头真实后端批量评测）

- 脚本位于 `scripts/manual/eval-tools.mjs`，沿用 [check-deepseek.mjs](../scripts/manual/check-deepseek.mjs) 的 `--run-live` 显式授权。脚本只随源码提供，默认 `pnpm test` 不执行。
- 在临时应用数据、资源和缓存目录中运行 `createCoreBackend()`，加载真实内置角色、工作区夹具和 14 个内置工具，通过 `conversations.sendMessage`、`drawLottery`、`interactions.complete` 等真实业务接口驱动。凭据由本次评测显式注入，避免读取日常会话及设置。结束时关闭后端和定时任务并清理临时文件。
- 在实际模型 HTTP 传输层设每次评测的总请求数及超时上限。摘要、重试、格式修复和自动续答共用预算。达到预算时停止发起新请求，取消在途评测，并在结果中报告终止原因和已用额度。剧本涉及外部工具服务时单独声明依赖及运行方式。
- 执行示例：
  ```sh
  node scripts/manual/eval-tools.mjs --run-live --provider deepseek --case file-encoding,cache-health
  ```
- 输出结构化评测汇总（终端表格，可选导出本地临时 JSON/Markdown）：记录每条剧本的**工具调用命中情况、参数错误与重试次数、格式修复次数、总步数、各步缓存命中率与耗时**。

## 7 安全与架构约束

- Fake Server、请求快照缓冲和 Step 统计位于 `src/backend/diagnostics/` 与 `src/backend/llm/`。共享剧本与契约位于 `src/shared/`。前端使用现有受鉴权的 HTTP/WS 客户端，原生保存走受校验的宿主 IPC。诊断 API 在后端再次检查开发者模式和会话权限，连点入口只负责显露设置。
- 关闭开发者模式时，新增诊断采集及界面均停用，现有正常会话用量和行为沿用原有流程。未启用 `$` 面板时，输入框把 `$` 文本当普通消息处理。

## 8 分阶段实施计划与后续扩展

### 8.1 分阶段落地

1. **首版**完成解锁、Step 统计、会话快照、三分段查看与预览导出。同时用独立测试构建中的 `format_repair` 剧本和可控故障响应做真实 HTTP 验收。公开发行构建按第 9 节核对包体。
2. **工具覆盖与快捷入口**已接入第 5.3 节剧本、`$` 面板、前缀对比、SSE 与 Responses。
3. **真实模型评测**已接入共享目录、应用内填入和准备操作，以及基于 `createCoreBackend()` 的 CLI。收费端点由运行者显式开启。

### 8.2 首版功能验收

- 协议用例覆盖缓存字段缺失、明确为 `0`、正数和无效总量，以及 Anthropic 缓存读取和写入的输入总量计算。另验证首步摘要不受同轮续答影响，HTTP 重试计入 attempt，自动及手动摘要归属正确。
- 快照用例覆盖两个会话分别开启、超长正文和附件裁剪、全局淘汰、默认导出字段，以及停止采集、删除会话、关闭模式和重启后的清理。请求仍在处理时清空数据，再确认回调无法重新写入。
- 在独立测试构建中从 UI 发送一次 `format_repair`，核对工具结果回传、3 个应用层 Step 和单次文件写入。模拟延迟取消和 HTTP 重试，再验证停止重启、切换连接及两个会话同时准备剧本时，过期连接或剧本不会发往真实模型，也不会串到其他会话。
- 用公开发行包确认开发者模式默认关闭、解锁和 JSON 导出可用、公开构建没有 Fake 路由或入口，普通发送与存档流程保持正常。

### 8.3 后续可扩展的诊断项

- **上下文预算与摘要压缩触发器**：Fake 控制台可为下一轮临时降低摘要阈值。先累积至少两轮历史，再用低阈值触发自动摘要，并在快照中检查 `summary` 步骤。
- **语音与演出故障诊断**仍是独立扩展项，包含单句 TTS 失败或超时注入、Python 心跳状态查看和 Live2D 全动作与表情试播。
- **持久化恢复演练**仍是独立扩展项，包含演出期间的历史编辑竞态、`retrySave` 故障注入和孤立资源 `collectUnused` 预览。提问、抽签及提醒的自动续答已接入 Fake 剧本。

## 9 安装包体积验收

### 9.1 打包边界与预算

[基础打包配置](../electron-builder.yml) 和 [发布配置](../electron-builder.release.mjs) 从 `out/**` 打包应用，并单独复制 `python` 和 `resources`。放在 `scripts/manual/` 的评测脚本只保留在源码中。公共诊断界面按需加载生成的 chunk 仍随包分发，因此一并计入增量。首版复用现有生产依赖和 UI 组件，在 [electron.vite.config.js](../electron.vite.config.js) 中通过编译期构建开关（如 `__ENABLE_FAKE_DIAGNOSTICS__`）控制 Fake 服务、路由、控制台与夹具的挂载，确保公开发行包构建时由打包器直接裁剪掉相关模块和 chunk，禁止把 CLI、Fake 服务及其夹具、原始请求样本或新增大型素材带入公开发行包。

以**公开发行包的新增体积为验收口径**。预算初值为每个公开分发产物 **增加不超过 200 KiB**，同时 `app.asar`、`app.asar.unpacked` 和其他安装资源合计 **增加不超过 256 KiB**。数值是首版预算，待首次对照构建校验。独立测试构建单独报告增量。

### 9.2 对照构建与验收记录

1. 选取加入诊断前的基线和待发布版本，或从同一实现以构建开关生成关闭及包含诊断的对照产物。每个平台各自固定架构、应用版本、Node/pnpm/Electron 版本、依赖锁文件、内置资源、签名、压缩和发布配置。与诊断无关的差异单独记录，避免混入功能增量。
2. 沿用现有候选构建配置生成 macOS arm64 的 DMG、更新 ZIP 和 Windows x64 的 NSIS 安装程序。在同一平台按字节记录每项产物的基线大小、待发布大小及差值。同时记录对应解包目录中 `app.asar`、`app.asar.unpacked`、其他安装资源的差值。`out/**` 的统计用于定位来源。
3. 检查 `app.asar` 和外置资源文件清单及新增生产依赖，确认只有公开诊断所需的产物进入发布包。发现超预算或夹带测试资源时，定位到新增 chunk、依赖或文件；修正后重新对照构建。预算调整应记录实际数据和原因，再作为发布验收依据。

### 9.3 本地审计入口

在同一平台和架构分别构建基线与候选包后，使用 [安装包审计脚本](../scripts/manual/audit-diagnostic-package.mjs) 检查按字节计算的差值和公开包内容。资源目录是 macOS 的 `.app/Contents/Resources` 或 Windows 解包产物的 `resources`。

```sh
node scripts/manual/audit-diagnostic-package.mjs \
  --baseline <基线产物目录> --candidate <候选产物目录> \
  --baseline-resources <基线资源目录> --candidate-resources <候选资源目录>
```

`--unpacked-only` 可仅检查资源体积和 `app.asar` 内容。两种模式均在超出预算或发现 Fake 服务、控制台、夹具及手动评测脚本时返回失败。

本地 macOS arm64 的独立公开构建已生成 DMG、更新 ZIP 和 ZIP blockmap。ZIP 完整性检查通过，审计没有发现 Fake 模块或入口。该次测量得到的候选包绝对大小为 DMG 185,156,256 字节、ZIP 185,415,064 字节、`app.asar` 148,703,646 字节、`app.asar.unpacked` 179,950 字节和其他资源 42,044,733 字节。体积增量验收仍需同配置的诊断前基线和 Windows x64 NSIS 对照。

## 10 模型文本维护位置

| 文本                                       | 维护位置                                                                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真实 API 评测的五组用户话术                | [共享真实剧本](../src/shared/diagnostic-scenarios.js) 中每轮的 `steps[].prompt`。应用内和 CLI 使用同一份                                                               |
| 通用角色扮演系统指令、角色上下文和输出格式 | [固定 Nunjucks 模板](../src/backend/llm/prompts/templates/) 中的 `system.njk`、`character-context.njk`、`output.njk` 和 `scenario.njk`                                 |
| 本轮控制块和历史摘要提示                   | [固定 Nunjucks 模板](../src/backend/llm/prompts/templates/) 中的 `runtime-controls.njk` 和 `summary.njk`                                                               |
| 模型输出失败后的格式修复提示               | [LLM 生成循环](../src/backend/llm/interface.js) 中的「上一响应的台词格式不合法」                                                                                       |
| 内置工具说明、参数解释和可见错误           | [工具实现](../src/backend/tools/) 的 `description`、`parametersSchema` 与业务错误文案。世界书查询说明在 [工具目录](../src/backend/tools/interface.js)                  |
| 默认角色描述和祥子分形态人设               | [内置角色清单](../resources/builtin-characters/manifest.json) 和 [祥子人设](../src/backend/bundled-characters/sakiko-forms.js)。已有角色的自定义描述保存在当前应用档案 |
| 工作区提示、提醒到期指令和异步工具结果说明 | [对话请求准备](../src/backend/conversation/interface.js) 中的工作区说明、`scheduled_reminder` 和 `async_tool_results`                                                  |
| 连接探测与旧 DeepSeek 专项测试             | [后端装配](../src/backend/create-core-backend.js) 的 `Reply OK.` 和 [DeepSeek 专项脚本](../scripts/manual/check-deepseek.mjs) 中的独立测试话术                         |
| Fake 台词、测试文件内容和模拟工具结果      | [模拟剧本](../src/backend/diagnostics/fake-scenarios.js) 和 [Fake 服务](../src/backend/diagnostics/fake-protocol-server.js)。这些固定文本用于离线验证                  |

运行真实 API 评测时，从所选服务注入 `DSAKIKO_EVAL_API_KEY`。先用 `--list` 查看用例，再用 `--run-live`、`--provider`、`--model` 和 `--case` 确定一次运行。可用 `--max-requests`、`--timeout-ms` 限制整次评测，使用 `--json`、`--markdown` 写出报告。天气剧本另外要求 `--allow-tool-network`，本地兼容端点可通过 `--base-url` 指定。
