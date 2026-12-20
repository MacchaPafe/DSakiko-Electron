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

## Android 整包更新

Android 和桌面共享仓库，各自有版本、候选、发布记录和更新索引。内测使用 `0.2.0-beta.1` 等版本。下面的准备只需做一次。如果已有用于分发的密钥，应沿用原件。

### 首次准备签名

在可信的本地机器上，从仓库根目录运行。使用 JDK 21 和 Node.js，已配置外置环境的 Mac 可以在命令前加 `dsakiko-android`。脚本只在仓库外新建目录，不联网，不打印密码，也不会覆盖已有目录。

```sh
keys="$HOME/.dsakiko-android-signing"
node scripts/release/android-keys.mjs "$keys"
```

目录中有以下四个文件。

| 文件          | 用途                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------ |
| `release.p12` | APK 签名库，别名 `dsakiko`。后续版本沿用同一签名身份。                                     |
| `password`    | 签名库和该别名使用的随机口令。                                                             |
| `index.pem`   | 独立的更新索引签名私钥。已经安装的 APK 持有对应公钥。                                      |
| `public.env`  | 证书指纹 `ANDROID_SIGNER_SHA256` 和索引公钥 `ANDROID_INDEX_PUBLIC_KEY`，供构建和发布校验。 |

**先加密备份整个目录，并确认能恢复。** 私钥和口令文件可直接读取，应保存在只有本人可访问的加密存储中。避免放在仓库、公开网盘或临时开发卷。丢失 APK 签名身份会影响已有用户的覆盖安装。索引私钥丢失也会影响旧版内置更新。参见 [Android 应用签名](https://developer.android.com/studio/publish/app-signing)。

Android 与桌面端一样，使用仓库级 Actions Secrets。无需创建 GitHub Environment。Android 候选工作流仅允许在默认分支手动运行，签名密钥分别传给 APK 构建和索引签名步骤。发布、回收任务均不读取签名私钥。

分支条件只约束这份工作流。拥有仓库写入权限的协作者可以通过其他工作流使用仓库密钥，应限制写入权限并审查工作流与构建脚本的变更。参见 [GitHub Actions 安全使用指南](https://docs.github.com/en/actions/reference/security/secure-use)。

以下操作会写入 GitHub 配置，执行前确认仓库和备份。可以使用已登录的 GitHub CLI，或在 Settings → Secrets and variables → Actions 中设置相同的两个仓库变量与五个仓库密钥。使用 PKCS12 时两项口令取自同一个文件。不要把私钥或口令放进参数、聊天、更新日志或构建产物。

```sh
keys="$HOME/.dsakiko-android-signing"
repo=MacchaPafe/DSakiko-Electron
gh variable set -R "$repo" -f "$keys/public.env"
base64 < "$keys/release.p12" | tr -d '\r\n' | gh secret set ANDROID_SIGNING_BASE64 -R "$repo"
gh secret set ANDROID_STORE_PASSWORD -R "$repo" < "$keys/password"
gh secret set ANDROID_KEY_PASSWORD -R "$repo" < "$keys/password"
gh secret set ANDROID_KEY_ALIAS -R "$repo" --body dsakiko
gh secret set ANDROID_INDEX_PRIVATE_KEY -R "$repo" < "$keys/index.pem"
```

R2 沿用仓库变量 `R2_ENDPOINT`、`R2_BUCKET` 和仓库密钥 `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。确认 `updates.dsakiko.com/android/` 对应该存储桶的 `android/`，更新索引不得被强制缓存。发布任务可选用已有的 `DSAKIKO_RELEASE_TAG_TOKEN`，遇到历史标签权限问题按上文处理。

桌面端「连接设备 → 手机客户端 → 下载客户端」仅在打开下载页时查询两个公开渠道。每个渠道先读取 CDN，再回退到 GitHub 的 `update-index` 分支。验签后按实际版本去重，优先推荐稳定版。二维码与复制链接指向对应来源的 APK，GitHub 按钮指向该版本的 `android-v<版本>` 发布页。所有来源均为 404 时显示尚未发布。轮换 `ANDROID_INDEX_PUBLIC_KEY` 时须同步更新[桌面端内置公钥](../src/main/updates/android-downloads.js)，并考虑已安装的旧版客户端。

### 构建与实机验收

候选上传后，工作流从手机更新域名回读索引、二维码和 APK。请求失败会在摘要中警告，文件内容不一致会中止构建。若 R2 上传成功但回读返回 403，请检查 Cloudflare 安全事件，确认允许公开读取候选目录中的 `index.json`、`qr.png` 和 APK，以及 `android/beta/`、`android/stable/` 下的更新索引和安装包。无需公开版本码记录、发布记录或存储桶列表。

1. 将工作流和对应源码合入默认分支。可在 `docs/release-notes/android/<版本号>.md` 写更新说明，正文上限 32000 字节。手机按纯文本显示，宜使用简短段落。缺省时应用不显示说明，GitHub 自动生成发布说明。
2. 手动运行 [Android · 构建发布候选](../.github/workflows/android-build-candidate.yml)，填写版本。只验证构建或安装时勾选「仅供冒烟测试」。每次预留新的 `versionCode`，包含放弃的尝试。工作流注入版本名与版本码，本地开发默认值仍来自 [version.properties](../android/version.properties)。
3. 在运行摘要中核对提交、候选编号、版本码和摘要。候选上传到 `android/candidates/<run_id>-<run_attempt>/`，保留 30 天。Actions 也保存独立下载产物。**候选不会推送到普通渠道，知道地址的人可以下载。** 签名包只供受信任的验收者使用。
4. 首次验收可以先用 `0.2.0-beta.1` 构建一个冒烟包，手动安装到手机。再用同版本构建普通候选，版本码会更高。两次都使用同一套正式密钥。包名为 `org.dsakiko.android`，与 `.debug` 分开安装和保存数据。
5. 在手机「设置 → 应用」连续点击 Android 版本五次，选择「扫码检查候选」。未连接电脑时也可以打开「其他连接方式 → 应用更新」。扫描运行摘要的二维码或选取二维码截图。核对编号和版本码，下载后手动确认安装。检查取消安装、默认安装器、升级后的配对、草稿和离线资源。测试后可退出本机开发者模式。
6. 扫码只接受编号，固定从候选目录加载签名索引和 APK，无 GitHub 回退。普通检查仍使用 Beta 或稳定渠道，先访问 CDN，再回退 GitHub。下载后核对摘要、包名、版本与签名身份。安装通过 ACTION_VIEW 交给默认安装器，不预查安装授权。「安装遇到问题？」可手动打开来源设置、另存或重新下载。

### 发布、重试与回收

- 验收通过后才运行 [Android · 发布已验收候选](../.github/workflows/android-publish-candidate.yml)，只填完整候选编号。工作流核对构建来源和签名快照，使用同一个 APK，创建 `android-v<版本>` 标签与 GitHub 草稿。回读附件校验后公开，保留桌面端 Latest。Beta 只更新 `android/beta/index.json`，稳定版同时更新 `android/stable/index.json`。先写共享的 `update-index` 分支，再刷新 R2 索引。
- 发布中断时查看 `android/published.json`。存在 `pending` 时只重试该编号，原候选受回收保护。已发布的同一候选可安全重试。若校验发现同名不同内容、降级或错误标签，应先查明原因，勿覆盖线上文件。永久保留 `android/version-codes/` 的编号记录。
- [Android · 清理过期候选](../.github/workflows/android-cleanup.yml) 每天北京时间 03:47 自动运行。手动运行默认预览，勾选后才删除。只清理整组已超过 30 天且没有待恢复发布的 Android 候选，保留已发布 APK、发布记录、版本码和桌面端资源。
