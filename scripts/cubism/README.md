# 构建 Cubism Wasm

[build.py](build.py) 读取本地的 Cubism SDK for Unity 5-r.4.2 BiRP 安装包，从中提取已固定 SHA-256 的 Emscripten 静态库，链接 WASI libc 和 [日志桥接代码](bridge.c)。脚本不联网，只生成 `src/renderer/src/performance/cubism/core.wasm`。常规前端构建无需重复链接。

SDK、静态库和生成的二进制均未纳入版本库。构建者应自行确认 [Unity SDK](https://www.live2d.com/en/sdk/download/unity/) 的使用和发布许可。普通开发环境未生成二进制时，两端会使用原有 JS 核心。

## 发布候选

[构建发布候选](../../.github/workflows/build-candidate.yml) 在 Ubuntu x64 上运行 [build-ci.sh](build-ci.sh)，只缓存 WASI SDK 压缩包。每次从 Live2D 官网获取指定版本，检查两个下载文件和包内静态库的 SHA-256。升级工具链时同步更新下载地址、校验值、编译器库目录和工作流缓存键。

[verify.mjs](verify.mjs) 直接调用应用的适配层验证核心初始化和版本。Linux 任务输出 SHA-256，并把单个 `core.wasm` 作为保留一天的工作流产物交给两个打包任务。macOS 和 Windows 按产物 ID 下载并核对摘要，再运行包含内置模型的测试。打包后，再从 `app.asar` 中校验桌面模块、WebUI 原件和两种压缩副本，并确认两端的 JS 回退脚本存在。任一校验失败都会阻止该平台上传安装文件。若中间产物已经过期，请重跑整个工作流。

在 Linux x64 上可用以下命令复测编译。需要 Bash、curl、tar、sha256sum、Python 3.11 和 Node.js 24。

```sh
RUNNER_TEMP="$(mktemp -d)" bash scripts/cubism/build-ci.sh
node scripts/cubism/verify.mjs build
```

## 本地手动构建

准备 Python 3.9+、支持 wasm32-wasip1 的 Clang 和 wasm-ld。将 [WASI SDK 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35) 中的 `wasi-sysroot-35.0+m.tar.gz` 与 `libclang_rt-35.0+m.tar.gz` 解压到同一目录，选用单线程 wasip1 版本。在项目根目录执行以下命令，先按实际路径修改前两行。

```sh
sdk=/path/to/CubismSdkForUnity-5-r.4.2.unitypackage
wasi=/path/to/wasi
python3 scripts/cubism/build.py "$sdk" \
  "$wasi/wasi-sysroot-35.0+m" \
  "$wasi/libclang_rt-35.0+m/wasm32-unknown-wasip1/libclang_rt.builtins.a"
pnpm build
```

本机在 Apple Silicon 上使用 Apple Clang 21 和 Rust 自带的链接器。没有独立的 wasm-ld 时，在 Python 命令末尾追加 `--linker "$(rustc --print sysroot)/lib/rustlib/aarch64-apple-darwin/bin/rust-lld"`。文件生成后重新启动开发服务，或重新构建两端。

## 验证

在有内置角色资源的环境中运行以下命令。检查运行结果的跳过计数。缺少内置角色时，使用真实角色的用例会跳过。缺少 Wasm 时，端到端用例验证 JS 路径。

```sh
pnpm exec vitest run tests/integration/cubism-core.test.js
pnpm exec vitest run --config vitest.e2e.config.js tests/e2e/welcome.test.js tests/e2e/web-cache.test.js
```

带 Wasm 的 WebUI 构建应包含 `out/web/assets/core-*.wasm`、`.gz`、`.br`。桌面构建在 `out/renderer/assets/wasm-*.js` 内包含二进制，正常打开 V3 模型时无单独的 Wasm 文件请求。两端都保留 JS 脚本以便回退。
