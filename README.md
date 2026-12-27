<div align="center">

<img src="./src/renderer/src/assets/welcome/logo.svg" alt="" width="72" />

# 数字小祥 · DSakiko

**和喜欢的角色聊天，一起演一段自己的故事。**

[下载与快速开始](#下载与快速开始) · [自由对话](#自由对话) · [剧情模式](#剧情模式) · [双人小剧场](#双人小剧场) · [手机续聊](#手机续聊) · [本地开发](#本地开发)

</div>

数字小祥是一款开源的 AI 角色扮演与陪伴应用。你可以和 Live2D 角色面对面聊天，听她用自己的声音念出台词，也可以退到观众席，给两位角色出一道难题，看看她们会怎么接戏。

Electron 版内置了《BanG Dream!》的丰川祥子、千早爱音和长崎素世。也支持自定义人设和导入 Live2D 模型。

![桌面对话中，白祥在练习室的钢琴旁邀请你坐到她身边](./docs/images/piano.webp)

## 自由对话

> **你**　祥子，明天的合奏我能坐在最后一排听吗？<br/>
> **祥子**　当然可以。不过，您怎么连座位都挑好了？<br/>
> **你**　怕坐得太近，听到一半忍不住跟着唱。<br/>
> **祥子**　那可糟了。坐在最后一排，我就听不见您的声音了。

聊着聊着，祥子问你明天想以什么身份参加排练。做第一位观众、当临时主唱，还是坐在旁边帮她翻谱？

**你可以自己写第四个选项。**

![角色提问卡提供三个选项，输入框里填着「我可以带上小提琴，和你合奏吗？」](./docs/images/question.webp)

> **你**　我可以带上小提琴，和你合奏吗？<br/>
> **祥子**　那我可得把琴凳挪开一点，给您的琴弓腾个地方了。

你也可以给角色发一张照片，跟她讨论明天穿什么，或请她在出门前提醒你带上琴谱。识图需要模型支持，提问、抽签、查天气和设置提醒等工具可以按对话开关。

<details>
<summary><b>这张提问卡是怎么出现的？</b> · Agent 工具调用</summary>

模型调用 `ask_user`，给出问题和候选答案。客户端把它们显示成一张卡片。你可以点选、自由填写或跳过。程序把结果作为新的输入交回模型，角色就能顺着你的回答继续聊。打开聊天记录，还可以查看这次工具调用。

![聊天记录中可以看到工具调用、自填的小提琴选项，以及祥子接下来的回复](./docs/images/tool-history.webp)

抽签也用到了这套交互。模型提出签项，你点击「开始抽签」后，由程序抽出结果，角色可以根据结果接着聊。详见[内置工具与调用流程](./docs/backend-tools.md)。

</details>

## 剧情模式

点一下舞台右上角的「剧情」，收起侧栏和输入框，像看视觉小说一样听角色说话。想接话时展开输入框就能继续。
![演出结束后的海边，黑祥说「……再陪我走一会儿吧。等桥上的灯熄了，我们就回去。」](./docs/images/night.webp)

**每段对话都有自己的舞台。** 白天在练习室合奏，晚上就去海边散步。你可以从图库下载场景，或导入自己的图片。祥子还内置了「白祥」和「黑祥」两套人格，分别对应她在 CRYCHIC 和 Ave Mujica 的时期。

- **角色与身份**　在「角色管理」里编辑角色的经历、性格和说话方式，给不同人格搭配服装与语音。你也可以设定自己的对话身份，试试以乐队成员或初次见面的观众开场。
- **动作与声音**　使用 Live2D V3 模型时，大模型可以为每句台词分别挑选动作和表情。启用 GPT-SoVITS 语音合成后，角色会配合语音开口说话，字幕也会跟随播放进度。
- **存档与回放**　想换个回答，可以修改消息、回溯，或从某一轮另开分支。

## 双人小剧场 

选好两位角色，写下故事开头，再点「生成本场」，就能让大模型编写一段双人对话。

<p align="center">
  <img src="./docs/images/theatre-setup.webp" alt="剧场设定中选择爱音和素世，填写咖啡厅里误点赞的情境" width="520" />
</p>

### 凌晨两点的赞

> **爱音**　凌晨两点，有人给我三年前的自拍点了个赞哦。<br/>
> **素世**　……我不是马上就取消了吗？

![咖啡厅里爱音和素世面对面，爱音笑着说「诶？我还没说是谁呢！」](./docs/images/theatre.webp)

你可以补充两个人各自的说话习惯和互动方式，附上参考文件，再调整演员的站位、大小和朝向，也可以随时再重写一次，看看会有什么新的场景。

## 手机续聊

电脑上的对话可以在手机上接着聊。想看角色时收起记录，想翻看之前的对话时，把记录往上拉。

<p align="center">
  <img src="./docs/images/web-stage.webp" alt="手机 WebUI 中的竖屏 Live2D 舞台" width="32%" />
  &nbsp;
  <img src="./docs/images/web-chat.webp" alt="手机 WebUI 展开同一段排练对话的完整聊天记录" width="32%" />
</p>

在电脑的「设置 → 连接设备」开启 「手机客户端」或「浏览器 WebUI」，让手机和电脑连上同一个局域网，扫码后在电脑上确认。两端共用一份存档，生成新回复和合成语音时需要电脑保持运行。

Android 客户端还可以提前下载对话和语音，离线看记录、重听台词。详见[设备配对说明](./docs/device-pairing.md)。

## 下载与快速开始

**0.2.0-beta.1** · [Windows x64 / macOS Apple Silicon](https://github.com/MacchaPafe/DSakiko-Electron/releases/tag/desktop-v0.2.0-beta.1) · [Android 配套客户端](https://github.com/MacchaPafe/DSakiko-Electron/releases/tag/android-v0.2.0-beta.1) · [所有版本](https://github.com/MacchaPafe/DSakiko-Electron/releases)

1. Windows 下载 `.exe`，macOS 下载 `.dmg`。首次打开请选择「快速开始」，用过 [Python 版](https://github.com/MacchaPafe/D_sakiko) 的用户也可以选「从旧版本导入数据」。
2. 想先试试文字聊天和 Live2D，可以跳过语音下载。进入主页后选一位角色，点「新对话」。如需配置模型，打开「设置 → 大模型连接」，可接入 DeepSeek、OpenAI、Gemini 等[模型服务](./docs/llm-providers.md)。
3. 想听角色说话，在「设置 → 附加资源下载」安装 GPT-SoVITS 语音模型和相应的角色语音包。想用麦克风输入，还可以安装语音识别模型。

## 本地开发

需要 Node.js 22.12+ 和 pnpm 12+。程序启动时会需要内置角色包，但因为体积较大，Git 仓库不包含，请按[内置角色资源说明](./docs/builtin-characters.md)准备 `resources/builtin-characters/manifest.json` 和 `archives/` 下的三份角色归档。

```sh
pnpm install
pnpm dev
```

用 `pnpm dev fresh-temp` 可以在独立临时档案里体验首次启动，退出时自动清理。

[开发指南与测试命令](./docs/development.md) · [架构与目录](./docs/architecture.md) · [Python 语音环境](./python/README.md) · [打包与发布](./docs/releasing.md) · [GPL-3.0](./LICENSE)

<sub>截图中的台词与互动情境为演示编写。</sub>
