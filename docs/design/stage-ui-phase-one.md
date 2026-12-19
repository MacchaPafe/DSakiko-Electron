# 舞台升级第 0 步与第一阶段验证

依据[实施计划](stage-ui-implementation-plan.md)第 3、4 节。改造基线为 `99cf387`。本轮保持原有聊天和剧情布局。主题和光照只预留设备偏好。正式的主题、侧栏、输入区和一镜到底动画留给后续阶段。

## 如何看实验室

运行 `pnpm dev`，进入「设置 → 实验性功能 → 实验室」。开发服务器关闭会让页面失去连接，临时档案还可能被清理，所以开发模式和 WebUI 提供「立即刷新」，桌面构建提供「立即重启」。两者都先在原处确认，可以选「稍后」或直接关闭设置。演出中断和未发送内容的风险会在确认前提示。

- 每个功能独立成卡。有详细设置的项目可以在关闭时提前配置。运行成功后，设置侧栏在实验室下方增加同一配置页的快捷入口。等待启用时没有入口，等待关闭时保留入口。没有配置页的项目只显示卡片。从卡片进入后可用「返回实验室」或 Esc 返回原位置。
- 舞台帧率可以调整显示位置、采样间隔和平均帧时间的显示。运行中修改即时生效。两行读数使用同一采样窗口。舞台统计 Pixi 主画布绘制，排除剪影等离屏绘制，页面统计 requestAnimationFrame 回调。毫秒数表示各自的平均间隔。关闭时解除绘制监听并取消页面回调。
- 启动计时显示页面加载到实验启动时的耗时，适合观察重启前后的差异。开关表示想要的状态，标题和状态点只统计当前运行的项目。
- 两项默认关闭，只出现在开发和 `labs-test` 构建。普通构建没有可试项目时，设置中隐藏整个入口。普通 `pnpm dev` 会预构建生产 WebUI，要在浏览器检查样例需单独构建测试版 WebUI。

## 代码边界

1. [HomePage](../../src/renderer/src/features/home/HomePage.jsx) 继续持有同一个舞台和 HomeFlow。角色分组和对话行、输入区、台词、布局分别抽到同目录的 HomeNavigation、Composer、StageSubtitle 和 use-home-layout。业务目标、输入草稿与布局相互独立。历史在窗口内记住上次手动阅读的对话和滚动位置。回到底部重新跟随，打开另一对话不会套用原位置。阅读位置不进存档。
2. [演出计划](../../src/shared/contracts/presentation.js) 的可选 `lineRef` 由后端从原始对话产生。实时台词、静态末句与整轮回放使用相同的对话、轮次、消息、段落、台词五级标识。旧服务没有完整引用时不输出定位键。后续动画应直接展开记录，禁止用台词字符串猜测。当前没有接入位移动画。
3. [桌面偏好](../../src/main/ui-preferences.js) 保持现有文件的严格格式。新增 `theme`、`stageLighting` 和 `lab.<id>` 单独写入 `ui-preferences.device.json`，与旧键共用串行写队列。坏字段单独忽略。设备文件无法解析时仍可读旧设置，写入失败可重试，不擅自覆盖坏文件。WebUI 以浏览器站点存储为边界，清理站点数据或更换源会重置本机偏好。
4. [声明表](../../src/renderer/src/features/labs/registry.js) 只接受随包模块。[运行控制器](../../src/renderer/src/features/labs/runtime.js) 为每个项目串行保存和启停。保存确认前不改变入口，加载失败保留重试。过期启动结果立即释放。模块应响应取消信号并在 dispose 中撤销订阅和任务，组件的副作用还需在卸载时清理。退出设置不影响实验。重启项按启动值运行，撤回修改可消除等待状态。
5. 实验声明的 `Icon` 供卡片和导航共用。可选的 `loadSettings` 单独加载默认导出的配置组件，不能要求实验实例已经启动。设备示例使用 `labOptions.frame-meter`，主进程校验选项。关闭只停用功能、释放运行资源和移除入口，保留配置及业务数据。
6. 开发模式由主进程校验 IPC 来源、等待偏好写入并重载当前窗口。保留 `will-navigate` 保护，不接收页面提供的地址。浏览器仍走页面刷新。若页面没有完成刷新，8 秒后显示重试提示。
7. 共享实验只用测试替身验证，缺少权威读取、写入与订阅实现时隐藏。真实共享项目需要后端校验和推送。

## 测量与结论

macOS 27.3 arm64，Electron 44.9.3，1440 × 1024，DPR 2。使用独立临时目录和内置祥子，默认背景、默认动作选择、备用 V3 服装，两句文字完全相同的日语台词及中文译文。模拟本地回复，不使用模型额度。回放用五秒静音 WAV 经过实际媒体播放。十角色场景包括七名无模型角色和两个同名对话。长消息、附件、工具、双人小剧场等由原有 [主页测试](../../tests/e2e/home.test.js) 覆盖。

下表为各一轮正式构建的页面帧间隔，单位毫秒。分别在改造前和第一阶段完成时采样，后者在生成及回放中还往返了剧情模式。两轮操作时长略有不同，只用于排查明显变化。

| 采样区间                   | 原中位数 / P95 | 本轮中位数 / P95 |
| -------------------------- | -------------- | ---------------- |
| 清空舞台尺寸缓存后重新加载 | 5.6 / 38.4     | 5.6 / 33.3       |
| 保留缓存重新加载           | 5.6 / 16.7     | 5.6 / 17.3       |
| 换装                       | 5.6 / 6.2      | 5.5 / 6.2        |
| 发送到第三次打开历史       | 5.5 / 6.2      | 5.6 / 6.3        |
| 后续开合到第六次收起       | 5.6 / 6.2      | 5.5 / 6.2        |
| 重新加载副本到回放切入剧情 | 5.5 / 16.7     | 5.6 / 11.7       |

- 本轮首次启动从页面导航到测试观察到舞台就绪约 504 ms。清缓存和热加载分别约 338 和 380 ms。这里没有测量进程创建前的系统开销，也没有清空系统文件缓存。
- 每个页面观测到一个舞台画布，开合记录和切换布局均保留原节点。两次重新加载各请求一次模型，换装增加一次，打开副本再增加一次。记录开合没有额外模型请求。回放切入剧情前后媒体起播累计一次。模型请求是网络层计数，不能推导 GPU 实例总数。
- 每页尺寸缓存读取一次，写入零次。浏览器报告的 JS 堆在各自采样点约为 29.4 和 33.1 MB，均未逐次攀升。单次粗粒度采样不足以归因或排除泄漏。未测显存、手机温升、真机旋转和 Windows 原生重启。
- 两句同文的实时台词分别指向正确记录，逐字阶段即可定位。重新加载后显示第二句，回放从第一句开始，音频启动可能早于字幕提交，测试等待键匹配。长记录折叠后可恢复阅读位置。
- Electron 与独立 Edge 在本机配对。浏览器的帧率开关在刷新后保留，桌面保持关闭。两端仍能同步新增、删除及断线重连后的对话。桌面退出测试经过真实 IPC 和清理，替换系统拉起调用为标记，再用同一测试目录启动并检查新旧设置。

## 肖像与光照

[离屏脚本](../../scripts/manual/render-live2d-frame.mjs) 可通过 JSON 指定 V2，V3 可传唯一入口的目录。上排对比脸部与拉远的横幅，下排从左到右为原图、冷环境色、再加左侧暖光、再加边缘光。使用固定构图和颜色，逐帧在离屏画布中计算，不会给正式舞台增加滤镜。

- 测了 15 组服装和动作组合，含 V2、V3、高双马尾与发饰、双手贴近嘴部、闭眼、散发以及用后端导入到临时资源库的本地模型。V2 初次沿用 V3 比例会触边，缩小渲染比例再裁切可获得完整轮廓。部分表情会闭眼，手部也会占据特写。建议优先使用中性姿势，低置信度时拉远或退回头像。不要对全部模型固定同一裁切比例。
- 同一个动作组的可用序号随服装变化。爱音春装的 surprise_C 序号 1 可用，祥子演出服同组只有序号 0。生成肖像前应检查动作表。
- 灯的冬季校服录了 48 帧、24 fps 的转头和口型变化，保留模型本身的物理更新。口型由参数驱动，未测试语音对齐。冷环境色对浅色头发和白衣偏强，左侧暖光能保住肤色，边缘光在发丝和衣袖外沿较显眼。建议 3C 先验证低强度环境色和有方向依据的柔光，边缘光暂缓。正式接入前仍需用真实背景和实时渲染做性能对照。

## 复现

以下从 Electron 仓库根目录执行，使用已安装依赖。先运行测试构建，最后恢复普通构建。配对测试使用本机回环地址与新的浏览器配置。

```sh
node_modules/.bin/electron-vite build --mode labs-test
node_modules/.bin/vite build --config vite.web.config.js --mode labs-test
DSAKIKO_LAB_UI=1 DSAKIKO_LAB_REPORT=.scratch/stage-check/labs DSAKIKO_STAGE_REPORT=.scratch/stage-check WEBUI_TEST_BROWSER=msedge \
  node_modules/.bin/vitest run --config vitest.e2e.config.js \
  tests/e2e/lab-development.test.js tests/e2e/stage-foundation.test.js tests/e2e/devices.test.js tests/e2e/host.test.js tests/e2e/storage.test.js
node_modules/.bin/electron-vite build
node_modules/.bin/vite build --config vite.web.config.js
node_modules/.bin/vitest run --config vitest.e2e.config.js tests/e2e/home.test.js tests/e2e/stage-foundation.test.js
node_modules/.bin/vitest run --maxWorkers=2 --testTimeout=20000
```

离屏试验需要本地模型。输出目录由脚本创建。环境变量设为 `still` 生成一张对照图，设为 `motion` 输出序列，省略则仅保存透明静帧。

```sh
DSAKIKO_STAGE_STUDY=motion node_modules/.bin/electron scripts/manual/render-live2d-frame.mjs \
  "$MODEL" .scratch/stage-check/portrait.png IDLE_C
ffmpeg -framerate 24 -i .scratch/stage-check/portrait.png.%d.png -pix_fmt yuv420p \
  -c:v libx264 -crf 16 .scratch/stage-check/light.mp4
```
