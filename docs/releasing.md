# Electron 打包与发布

发布目标是 macOS arm64 和 Windows x64。macOS 首次安装用 DMG，Sparkle 从签名 appcast 获取 ZIP 或相邻 `.delta`。Windows 首次安装和自动更新用同一 NSIS `.exe`，由 `.blockmap` 和 HTTP Range 支持差分下载到目标版。

## GitHub 和 R2

工作流从新仓库默认分支手动运行。GitHub Releases 存安装包和差分文件，索引保存在 `update-index` 分支。R2 通过 `updates.dsakiko.com` 提供安装包、更新索引和打包用的内置角色归档。`beta/` 接收正式及预发布，`stable/` 接收正式发布。版本化文件长期缓存，索引和 `published.json` 保持 `Cache-Control: no-store`，CDN 不覆盖该规则。稳定索引只保留正式版本，如果可用差分链必须经过预发布版本，稳定用户会下载完整 ZIP。

在 GitHub 仓库的「Settings → Secrets and variables → Actions」中配置以下仓库级 Variables 和 Secrets。两个发布工作流分别手动触发。构建候选后，只有再运行「发布已验收候选」，客户端读取的索引才会更新。

| 配置项    | 名称                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Variables | `R2_ENDPOINT`、`R2_BUCKET`、`DSAKIKO_UPDATE_CDN_URL`、`DSAKIKO_BUILTIN_CHARACTERS_URL`、`DSAKIKO_SPARKLE_PUBLIC_KEY`、`DSAKIKO_WINDOWS_UPDATE_PUBLIC_KEY` |
| Secrets   | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`DSAKIKO_DOWNLOAD_TOKEN`、`DSAKIKO_SPARKLE_PRIVATE_KEY`、`DSAKIKO_WINDOWS_UPDATE_PRIVATE_KEY`                 |

`R2_ENDPOINT` 是 R2 S3 API 终点。两个公开下载 URL 以 `/` 结尾。`DSAKIKO_BUILTIN_CHARACTERS_URL` 提供 `manifest.json` 和 `archives/{sakiko,anon,soyo}.tar.gz`，使用已准备的三份内置角色归档。GSV 权重、语音运行环境和其他大型资源仍按需获取。`DSAKIKO_DOWNLOAD_TOKEN` 是公开客户端使用的只读资源凭据。

Sparkle 公钥为工具 `generate_keys` 输出，私钥为 `generate_keys -x` 导出内容。Windows 另用一对 Ed25519 密钥，变量接受 Base64 编码的 SPKI DER 公钥，机密接受 Base64 编码的 PKCS#8 DER 私钥。两对私钥均应备份。实际打包和签名工作流必须使用相应的配对密钥。

## 候选构建中的 Cubism Wasm

正式候选和冒烟候选都先在 Linux 上编译一次 [Cubism Wasm](../scripts/cubism/README.md)。该任务直接下载固定版本的官方 SDK，无需新增 R2 文件或仓库密钥。macOS 和 Windows 共用同一份二进制，两个平台都要通过包内校验。临时核心单独保留一天，候选汇总步骤只收集 `installer-*`。应用在用户设备上仍可自动回退至 JS。

## 候选、验收和发布

1. 可在仓库的 `docs/release-notes/<版本号>.md` 填写更新日志，支持列表、Markdown 小标题和链接。文件缺失或正文为空时，应用只显示更新状态，发布时 GitHub 自动生成 Release 说明。触发「构建发布候选」，输入与文件名一致的版本号。CI 打包、运行测试并上传候选。记录工作流给出的候选编号。
2. 用旧版应用验证候选升级。支持更新日志的客户端可在「设置 → 应用 → 程序更新」展开核对正文。候选会把同一份日志写入 macOS 和 Windows 的签名索引，并在正式发布时用作 GitHub Release 正文。选择 CDN，并在启动进程时设置 `DSAKIKO_UPDATE_CANDIDATE=<候选编号>`，更新器会读取 R2 上该候选的已签名索引。首次手动安装可通过工作流提供的候选路径取得产物。GitHub 更新链路在发布后验收，因为候选索引引用的 Releases 文件在确认后公开。
3. 在 macOS 上验证跨两个差分、最终重启一次和完整包回退。使用带正常下载标记的旧版，并在更新前后测试麦克风。Windows 验证直接跳过版本的差分下载、清除旧安装器缓存时的完整包回退，以及下载和安装期间语音进程的退出。用可以直连的大陆网络访问 R2，并确认 Windows 下载 URL 支持 `206`。
4. 触发「发布已验收候选」并输入候选编号。工作流重新核对文件哈希、将同一份产物发布到 GitHub，随后更新两个托管端的索引。如果一部分已经发布，重新运行相同候选，直至完成。需要重做候选产物时提升版本号，保证归档和 blockmap 的历史 URL 对应固定字节。

### 发布标签被 GitHub 拒绝时

发布脚本会先核实 `desktop-v<版本>` 指向候选记录的 `revision`。候选构建后若默认分支修改过工作流文件，GitHub 可能要求额外的工作流写权限才能给旧提交创建标签。遇到 403 时，可用仓库维护者账号执行报错中给出的 `git push origin <候选完整 SHA>:refs/tags/desktop-v<版本>`，然后重新发布同一候选。已存在的标签会核对提交，指向不同提交时流程会停止。如果失败运行来自仍向 GitHub 传递 `--target <历史 SHA>` 的旧脚本，请在包含本修复的分支新开一次「发布已验收候选」，填写原候选编号。账本中的 `pending` 可直接续用。

需要自动处理此情形时，可选配仓库 Secret `DSAKIKO_RELEASE_TAG_TOKEN`，使用仅授权当前仓库、具有 Contents 和 Workflows 写权限的细粒度令牌。建标签以外的 GitHub 发布操作沿用工作流自己的令牌。

### 仅用于冒烟测试

在「构建发布候选」中勾选「仅用于冒烟测试」，输入高于已发布版本的目标版本，可使用相同源代码重复构建。工作流用新的候选编号存放本次完整包、差分、当前发布版的 Windows blockmap 和签名 CDN 索引。正式版本号仍可用于之后的发布构建。用当前已安装版选择 CDN，按上面的方式设置候选编号并启动，测试真实下载与安装。

测试完成后，可在「回收桌面发布资源」填入本次候选编号并勾选「实际执行删除」，或等待七天后的例行回收。上传中断的冒烟运行同样按编号回收。「发布已验收候选」仅接受普通候选。测试机已安装冒烟版本时，下轮从旧版测试前需恢复旧版。

角色音色、Whisper 模型和 ASR/GSV 运行环境统一从 ModelScope 下载。GPT-SoVITS 基础权重可在应用设置中选择 ModelScope 或 Hugging Face。

## 更新源回退与 R2 回收

客户端以用户选择的镜像为首选。R2 检查或准备更新失败时，通过 GitHub 检查同一发布渠道一次。R2 已识别新版时，GitHub 需要提供同版或更高版。验收候选沿用指定索引。两个同渠道索引都返回 404 时，界面显示「当前渠道暂无可用更新」。

构建 `0.1.0-beta.4` 时勾选 `reset_beta_history`，从完整包开启新的 beta 差分链。发布后回收任务核对双源索引及当前包，再清理旧三版在 R2 的完整包与 macOS 差分。GitHub 历史附件和已发布的 Windows blockmap 继续保留。

R2 保留两个在线渠道目标的 ZIP、DMG、EXE 和 blockmap。完整包退出最后一个渠道后留 7 天，macOS 历史 ZIP 在 GitHub 附件哈希一致时可迁移链接并重签索引，R2 继续提供窗口内的差分。普通候选从记录写入起留 7 天，发布账本标记为 `pending` 时等待恢复。回收只操作桌面发布对象，版本摘要记录保留用于校验不可变 URL。

发版成功后以及每天 03:17（北京时间）自动运行回收。任务与候选上传、发布共用并发队列。回收失败只影响该次清理，发布账本保持已提交状态。每个拟删的已发布附件都要有摘要一致的 GitHub 副本，无法核对账本、线上索引或有效候选时中止清理。

本地预览需配置 `R2_ENDPOINT`、`R2_BUCKET`、`DSAKIKO_UPDATE_CDN_URL`、`GITHUB_REPOSITORY` 和 R2 读取凭据。有 `gh` 登录即可从终端触发 Actions 预览或实际清理。

```sh
node scripts/release/cleanup.mjs
node scripts/release/cleanup.mjs --dispatch
node scripts/release/cleanup.mjs --dispatch --apply
node scripts/release/cleanup.mjs --dispatch --apply --abandon 123456789-1
```

`--abandon` 提前作废一个未开始发布的候选。只传 `--dispatch --abandon` 可以先看影响范围，执行时仍会保护线上或其他候选共用的对象。
