# HTTP / WebSocket 适配

`http-server.js` 将正式后端模块映射到共享白名单 `src/shared/contracts/api.js`。由 Electron 主进程调用 `startHttpServer(backend)`，桌面内部入口仅监听 `127.0.0.1`，不要求独立守护进程。

业务客户端位于 `src/renderer/src/backend/client.js`。读写命令通过 HTTP，页面通过 WebSocket 订阅对话、演出、工具交互和设置。

写入前客户端按需申请命令会话。[`command-sessions.js`](./command-sessions.js) 分开管理在途任务与已完成结果，读写请求捎带累计确认。恢复事件订阅时随票据请求核对命令会话，过期后仅为新操作建立窗口。显式重试使用当前 `client.createCommandId()` 分配的同一个标识，确认或过期后不再重放。

主页用 `conversations.observe(chatId, listener, { historyDeltas: true })` 订阅只读快照。首次订阅和重连会收到完整状态，后续消息携带基线版本、当前运行状态、变更的聊天资料与要替换的历史轮次区段。客户端重建完整快照，复用未修改的轮次。版本不匹配时重新连接并取得新基线。默认订阅仍会收到独立的完整快照。

单条订阅建立失败时，服务端释放该次登记并返回 `{kind: 'subscription-error', id, problem}`。客户端移除这一条订阅，通知 `observe` 的 `onProblem` 回调。连接和其他订阅不受影响。需要重试时重新订阅，已经取消或失败的订阅不会在重连时恢复。页面复用同一个 ID 时，旧任务迟到的快照、失败或释放函数均不能影响新的登记。

聊天草稿通过 `assets.uploadFile(file, metadata)` 将文件字节和 JSON 命令放在同一个表单中上传，命令身份和文件摘要共同用于去重。原有 Base64 JSON 调用仍可使用。JSON 请求体上限 8 MiB。仅 `assets.upload` 接收文件表单，单文件上限 64 MiB，命令字段限制在 64 KiB 内。服务端将文件流写入独立临时目录，计算 SHA-256 后沿用原来的命令窗口，等待导入或重试结果后清理临时目录。桌面超过 5 MiB 的聊天附件继续走原生导入。

鉴权、去重、调用示例及实际实现边界见 [backend-implementation.md](../../docs/backend-implementation.md)。

## 批量资源租约

三个批量方法每次接收一个数组，长度为 1 到 128。响应与请求顺序相同，逐项给出 `{value}` 或 `{problem}`，单项过期不影响其它项。

- `assets.accessBatch` 接收 AssetRef，逐项签发独立的短期访问票据。
- `assets.renewLeases` 与 `assets.releaseLeases` 接收 `{kind, id}`。kind 仅允许 `access` 或 `draft`，id 对应票据或草稿编号。调用方不能直接指定后端持有者。
- 正式客户端会合并同一轮的访问申请与释放，自动续期只发一批或按上限分批。页面使用最初得到的本地句柄释放资源。后端明确报告过期时，客户端申请全新的凭据并更新对应 URL。原生文件导入使用 `currentDraftId` 取得当前后端身份，成功后补登记资源引用。

参见[资源生命周期](../../docs/data-directories-and-resources.md#引用生命周期与聊天版本清理)。

可选的设备入口由 [device-service.js](device-service.js) 管理，默认关闭。网页同源 HTTP / WS 和原生 HTTPS / WSS 由 [device-listeners.js](device-listeners.js) 独立启停，原生网卡变化时同步更新 mDNS。桌面管理、签名编码、认证与撤销规则见[连接设备和访问会话](../../docs/device-pairing.md)。
