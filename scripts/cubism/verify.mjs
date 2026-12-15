import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { normalize } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { createWasmCore } from '../../src/renderer/src/performance/cubism/wasm.js'

function verifyPackage(bytes) {
  // 与 electron-builder 使用同一版 ASAR 读取器，检查最终打包内容而非 out 中间目录。
  const builder = createRequire(import.meta.resolve('electron-builder'))
  const asar = createRequire(builder.resolve('app-builder-lib'))('@electron/asar')
  const packages = globSync([
    'dist/mac*/*.app/Contents/Resources/app.asar',
    'dist/win-unpacked/resources/app.asar'
  ])
  if (packages.length !== 1) throw new Error('每个平台应当仅生成一份 app.asar')
  const archive = packages[0]
  const files = asar
    .listPackage(archive)
    .map((name) => name.replaceAll('\\', '/').replace(/^\//, ''))
  // 匹配路径时统一用斜线，读取时 ASAR 按操作系统的路径分隔符逐层查找。
  const read = (name) => asar.extractFile(archive, normalize(name))
  const web = files.filter((name) => /^out\/web\/assets\/core-[\w-]+\.wasm$/.test(name))
  if (web.length !== 1 || !read(web[0]).equals(bytes))
    throw new Error('WebUI 的 Wasm 核心缺失或不一致')
  if (
    !gunzipSync(read(web[0] + '.gz')).equals(bytes) ||
    !brotliDecompressSync(read(web[0] + '.br')).equals(bytes)
  )
    throw new Error('WebUI 的 Wasm 压缩副本不一致')
  const desktop = files.filter((name) => /^out\/renderer\/assets\/wasm-[\w-]+\.js$/.test(name))
  if (desktop.length !== 1 || !read(desktop[0]).includes(bytes.toString('base64')))
    throw new Error('桌面端内嵌的 Wasm 核心缺失或不一致')
  for (const target of ['renderer', 'web']) {
    if (!read('out/' + target + '/cubism/core5/live2dcubismcore.min.js').length)
      throw new Error('缺少 JS 回退核心')
  }
}

const stage = process.argv[2]
if (!['build', 'download', 'package'].includes(stage)) throw new Error('请指定校验阶段')
const bytes = readFileSync('src/renderer/src/performance/cubism/core.wasm')
const sha256 = createHash('sha256').update(bytes).digest('hex')
if (stage !== 'build' && sha256 !== process.env.CUBISM_WASM_SHA256)
  throw new Error('核心校验和与 Linux 编译结果不一致')
// 加载时执行真实的日志初始化和版本检查，避免生成只能回退的安装包。
createWasmCore(new WebAssembly.Module(bytes))
if (stage === 'package') verifyPackage(bytes)
console.log('sha256=' + sha256)
