# HTTP / WebSocket 适配

`http-server.js` 将正式后端模块映射到共享白名单 `src/shared/contracts/api.js`。由 Electron 主进程调用 `startHttpServer(backend)`，仅监听 `127.0.0.1`，不要求独立守护进程。

业务客户端位于 `src/renderer/src/backend/client.js`。读写命令通过 HTTP，页面通过 WebSocket 订阅对话、演出、工具交互和设置。

主页用 `conversations.observe(chatId, listener, { historyDeltas: true })` 订阅只读快照。首次订阅和重连会收到完整状态，后续消息携带基线版本、当前运行状态、变更的聊天资料与要替换的历史轮次区段。客户端重建完整快照，复用未修改的轮次。版本不匹配时重新连接并取得新基线。默认订阅仍会收到独立的完整快照。

聊天草稿通过 `assets.uploadFile(file, metadata)` 将文件字节和 JSON 命令放在同一个表单中上传，命令身份和文件摘要共同用于去重。原有 Base64 JSON 调用仍可使用。两种 HTTP 格式都遵守 8 MiB 请求体上限，桌面超过 5 MiB 的附件继续走原生导入。

鉴权、去重、调用示例及实际实现边界见 [backend-implementation.md](../../docs/backend-implementation.md)。
