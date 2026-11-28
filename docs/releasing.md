# Electron 打包与发布

发布目标是 macOS arm64 和 Windows x64。macOS 首次安装用 DMG，Sparkle 从签名 appcast 获取 ZIP 或相邻 `.delta`。Windows 首次安装和自动更新用同一 NSIS `.exe`，由 `.blockmap` 和 HTTP Range 支持差分下载到目标版。

## GitHub 和 R2

工作流从新仓库默认分支手动运行。GitHub Releases 存安装包和差分文件，索引保存在 `update-index` 分支。R2 用自定义域名，同时承载安装包、索引和角色音色。`beta/` 接收正式及预发布，`stable/` 接收正式发布。版本化文件长期缓存，索引和 `published.json` 保持 `Cache-Control: no-store`，CDN 不覆盖该规则。稳定索引只保留正式版本，如果可用差分链必须经过预发布版本，稳定用户会下载完整 ZIP。

配置以下 Actions 环境。

| 环境                 | Variables                                                                                                                                                 | Secrets                                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `release-candidate`  | `R2_ENDPOINT`、`R2_BUCKET`、`DSAKIKO_UPDATE_CDN_URL`、`DSAKIKO_BUILTIN_CHARACTERS_URL`、`DSAKIKO_SPARKLE_PUBLIC_KEY`、`DSAKIKO_WINDOWS_UPDATE_PUBLIC_KEY` | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`DSAKIKO_DOWNLOAD_TOKEN`、`DSAKIKO_SPARKLE_PRIVATE_KEY`、`DSAKIKO_WINDOWS_UPDATE_PRIVATE_KEY` |
| `release-production` | `R2_ENDPOINT`、`R2_BUCKET`                                                                                                                                | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`                                                                                                |

`R2_ENDPOINT` 是 R2 S3 API 终点。两个公开下载 URL 以 `/` 结尾。`DSAKIKO_BUILTIN_CHARACTERS_URL` 提供 `manifest.json` 和 `archives/{sakiko,anon,soyo}.tar.gz`，使用已准备的三份内置角色归档。GSV 权重、语音运行环境和其他大型资源仍按需获取。`DSAKIKO_DOWNLOAD_TOKEN` 是公开客户端使用的只读资源凭据。

Sparkle 公钥为工具 `generate_keys` 输出，私钥为 `generate_keys -x` 导出内容。Windows 另用一对 Ed25519 密钥，变量接受 Base64 编码的 SPKI DER 公钥，机密接受 Base64 编码的 PKCS#8 DER 私钥。两对私钥均应备份。实际打包和签名工作流必须使用相应的配对密钥。

## 候选、验收和发布

1. 触发「构建发布候选」，输入版本（例如 `0.1.0-beta.1`）。CI 打包、运行测试并上传候选。记录工作流给出的候选编号。
2. 用旧版应用验证候选升级。选择 CDN，并在启动进程时设置 `DSAKIKO_UPDATE_CANDIDATE=<候选编号>`，更新器会读取 R2 上该候选的已签名索引。首次手动安装可通过工作流提供的候选路径取得产物。GitHub 更新链路在发布后验收，因为候选索引引用的 Releases 文件在确认后公开。
3. 在 macOS 上验证跨两个差分、最终重启一次和完整包回退。使用带正常下载标记的旧版，并在更新前后测试麦克风。Windows 验证直接跳过版本的差分下载、清除旧安装器缓存时的完整包回退，以及下载和安装期间语音进程的退出。用可以直连的大陆网络访问 R2，并确认 Windows 下载 URL 支持 `206`。
4. 触发「发布已验收候选」并输入候选编号。工作流重新核对文件哈希、将同一份产物发布到 GitHub，随后更新两个托管端的索引。如果一部分已经发布，重新运行相同候选，直至完成。需要重做候选产物时提升版本号，保证归档和 blockmap 的历史 URL 对应固定字节。

角色音色的 R2 镜像可单独触发「同步角色音色到 R2」。脚本从发布清单逐个下载、校验并上传，发布端只暂存一个音色文件。应用选择「Hugging Face」时从其上游仓库取得基础权重，角色音色从这个 R2 镜像取得。
