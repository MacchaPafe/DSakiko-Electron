import { app, BrowserWindow, net, protocol } from 'electron'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 在 dsakiko-electron 下运行：pnpm exec electron scripts/manual/render-live2d-frame.mjs [模型目录或 JSON] [输出 PNG] [动作组] [表情名] [动作序号，从零开始]
const electronRoot = fileURLToPath(new URL('../../', import.meta.url))
const projectRoot = path.dirname(electronRoot)
const defaultModel = path.join(
  projectRoot,
  'live2d_related/anon/extra_model/adv_live2d_anon_002_casual_spring_01'
)
const modelInput = path.resolve(process.argv[2] || defaultModel)
const outputPath = path.resolve(
  process.argv[3] || path.join(projectRoot, '.scratch/live2d-preview/anon-spring.png')
)

/**
 * @typedef {object} FrameOptions
 * @property {boolean} legacy 是否使用 Cubism 2。
 * @property {string} study 可选的对照图或动作序列。
 * @property {string} modelUrl 模型 JSON 地址。
 * @property {string} motionGroup 要截取的动作组。
 * @property {number} motionIndex 组内动作序号，默认取第一个动作。
 * @property {string} expression 表情名，空字符串表示保留动作表情。
 */

/**
 * 在隔离的渲染页面中生成透明 PNG，不依赖屏幕分辨率或窗口截图。
 * @param {FrameOptions} options 渲染配置。
 * @returns {Promise<{dataUrl: string, width: number, height: number, frames?: string[]}>} 裁去透明留白的截图。
 */
async function renderFrame(options) {
  const PIXI = globalThis.PIXI
  const canvasWidth = 3200
  const canvasHeight = 4000
  const pixiApp = new PIXI.Application({
    width: canvasWidth,
    height: canvasHeight,
    resolution: 1,
    backgroundAlpha: 0,
    antialias: true,
    autoStart: false,
    preserveDrawingBuffer: true
  })
  globalThis.document.body.appendChild(pixiApp.view)
  const model = await PIXI.live2d.Live2DModel.from(options.modelUrl, {
    autoUpdate: false,
    autoInteract: false,
    motionPreload: 'NONE',
    idleMotionGroup: options.motionGroup
  })
  pixiApp.stage.addChild(model)
  const scale = Math.min((canvasWidth - 160) / model.width, (canvasHeight - 160) / model.height)
  model.scale.set(options.legacy ? scale * 0.6 : scale)
  model.anchor.set(0.5, 0.5)
  model.position.set(canvasWidth / 2, canvasHeight / 2)

  if (!(await model.motion(options.motionGroup, options.motionIndex, 3))) {
    throw new Error(`无法加载动作组：${options.motionGroup}`)
  }
  if (options.expression && !(await model.expression(options.expression))) {
    throw new Error(`无法加载表情：${options.expression}`)
  }

  // 模型在实际绘制时才更新物理状态；逐帧推进一秒，避免截到初始化姿势。
  for (let frame = 0; frame < 60; frame += 1) {
    model.update(1000 / 60)
    pixiApp.renderer.render(pixiApp.stage)
  }

  const canvas = globalThis.document.createElement('canvas')
  canvas.width = canvasWidth
  canvas.height = canvasHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(pixiApp.view, 0, 0)
  const pixels = context.getImageData(0, 0, canvasWidth, canvasHeight).data
  let left = canvasWidth
  let top = canvasHeight
  let right = -1
  let bottom = -1
  for (let y = 0; y < canvasHeight; y += 1) {
    for (let x = 0; x < canvasWidth; x += 1) {
      if (pixels[(y * canvasWidth + x) * 4 + 3] === 0) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < 0) throw new Error('渲染结果完全透明，请检查模型和 WebGL')
  if (left === 0 || top === 0 || right === canvasWidth - 1 || bottom === canvasHeight - 1) {
    throw new Error('角色触及画布边缘，请减小渲染比例后重试，避免保存截断的图片')
  }

  const padding = 24
  const cropped = globalThis.document.createElement('canvas')
  cropped.width = right - left + 1 + padding * 2
  cropped.height = bottom - top + 1 + padding * 2
  cropped.getContext('2d').drawImage(canvas, padding - left, padding - top)
  const result = {
    dataUrl: cropped.toDataURL('image/png'),
    width: cropped.width,
    height: cropped.height
  }
  // 仅离线试验。保持取景框不变，每帧四种光照都从同一张透明画面计算。
  if (options.study) {
    const unit = (bottom - top) / (options.legacy ? 1 : 2.1)
    const center = (left + right) / 2
    const sheet = globalThis.document.createElement('canvas')
    sheet.width = 960
    sheet.height = 480
    const ctx = sheet.getContext('2d', { willReadFrequently: true })
    result.frames = []
    let phase = 0
    if (options.study === 'motion' && !options.legacy) {
      model.internalModel.on('beforeModelUpdate', () => {
        const core = model.internalModel.coreModel
        core.setParameterValueById('ParamAngleX', 23 * Math.sin(phase))
        core.setParameterValueById('ParamMouthOpenY', 0.7 * Math.abs(Math.sin(phase * 4)))
      })
    }
    for (let n = 0; n < (options.study === 'motion' ? 48 : 1); n++) {
      if (options.study === 'motion') {
        phase = (n * Math.PI) / 24
        model.update(1000 / 24)
        pixiApp.renderer.render(pixiApp.stage)
      }
      ctx.clearRect(0, 0, 960, 480)
      ctx.drawImage(
        pixiApp.view,
        center - 0.45 * unit,
        top + 0.09 * unit,
        0.9 * unit,
        0.3 * unit,
        0,
        0,
        480,
        160
      )
      ctx.drawImage(
        pixiApp.view,
        center - 0.6 * unit,
        top,
        1.2 * unit,
        0.4 * unit,
        480,
        0,
        480,
        160
      )
      ctx.drawImage(
        pixiApp.view,
        center - 0.3 * unit,
        top - 0.02 * unit,
        0.6 * unit,
        0.8 * unit,
        0,
        160,
        240,
        320
      )
      const original = ctx.getImageData(0, 160, 240, 320)
      for (let level = 1; level < 4; level++) {
        const copy = new globalThis.ImageData(new Uint8ClampedArray(original.data), 240, 320)
        const data = copy.data
        for (let i = 0; i < data.length; i += 4) {
          if (!data[i + 3]) continue
          const x = (i / 4) % 240
          const key = level >= 2 ? Math.max(0, 1 - x / 160) : 0
          const edge =
            level === 3 && x > 2 ? Math.max(0, (data[i + 3] - data[i - 12 + 3]) / 255) : 0
          data[i] = data[i] * 0.87 + key * 36 + edge * 60
          data[i + 1] = data[i + 1] * 0.92 + key * 24 + edge * 48
          data[i + 2] = data[i + 2] * 0.98 + key * 12 + edge * 26
        }
        ctx.putImageData(copy, level * 240, 160)
      }
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#47536b'
      ctx.fillRect(0, 0, 960, 480)
      ctx.globalCompositeOperation = 'source-over'
      result.frames.push(sheet.toDataURL('image/png'))
    }
  }
  model.destroy({ texture: true, baseTexture: true })
  pixiApp.destroy(true)
  return result
}

/**
 * 解析单个模型入口，Cubism 2 需直接传入文件名，目录中存在多个入口时拒绝猜测。
 * @param {string} input 模型目录或 JSON 文件。
 * @returns {Promise<string>} 模型入口的绝对路径。
 */
async function resolveModelFile(input) {
  if (!(await stat(input)).isDirectory()) return input
  const entries = (await readdir(input)).filter((name) => name.endsWith('.model3.json'))
  if (entries.length !== 1) throw new Error('请指定唯一的 .model3.json 文件')
  return path.join(input, entries[0])
}

// 自定义本地协议让 JSON、纹理与运行库同源加载，无需启动服务器或关闭浏览器安全检查。
protocol.registerSchemesAsPrivileged([
  { scheme: 'snapshot', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const sessionDirectory = await mkdtemp(path.join(tmpdir(), 'dsakiko-live2d-frame-'))
app.setPath('userData', sessionDirectory)
const timeout = setTimeout(() => {
  console.error('Live2D 截图超时（60 秒）')
  app.exit(1)
}, 60_000)

/** 执行截图并清理临时会话；不阻塞 ESM 入口完成加载和 Electron 的 ready 事件。 */
async function main() {
  try {
    const modelFile = await resolveModelFile(modelInput)
    const legacy = modelFile.endsWith('.model.json')
    const modelDirectory = path.dirname(modelFile)
    const runtimeFiles = new Map([
      ['/pixi.js', path.join(electronRoot, 'node_modules/pixi.js/dist/browser/pixi.min.js')],
      [
        '/core.js',
        path.join(
          electronRoot,
          legacy
            ? 'src/renderer/public/live2d.min.js'
            : 'src/renderer/public/cubism/core5/live2dcubismcore.min.js'
        )
      ],
      [
        '/display.js',
        path.join(
          electronRoot,
          legacy
            ? 'node_modules/pixi-live2d-display/dist/cubism2.min.js'
            : 'node_modules/pixi-live2d-display/dist/cubism4.min.js'
        )
      ]
    ])
    console.log('等待 Electron 就绪…')
    await app.whenReady()
    console.log('Electron 已就绪，加载本地渲染页面…')
    protocol.handle('snapshot', async function serveLocalAsset(request) {
      const url = new URL(request.url)
      if (url.hostname !== 'local') return new Response('Not found', { status: 404 })
      if (url.pathname === '/') {
        return new Response(
          '<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>' +
            '<script src="/pixi.js"></script><script src="/core.js"></script>' +
            '<script src="/display.js"></script>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
      }
      let file = runtimeFiles.get(url.pathname)
      if (!file && url.pathname.startsWith('/model/')) {
        file = path.resolve(
          modelDirectory,
          decodeURIComponent(url.pathname.slice('/model/'.length))
        )
        const relative = path.relative(modelDirectory, file)
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          return new Response('Forbidden', { status: 403 })
        }
      }
      if (!file) return new Response('Not found', { status: 404 })
      return net.fetch(pathToFileURL(file).href)
    })
    const window = new BrowserWindow({
      show: false,
      width: 800,
      height: 1000,
      webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true }
    })
    window.webContents.on('console-message', function reportRendererMessage(details) {
      if (details.level === 'error') console.error(details.message)
    })
    await window.loadURL('snapshot://local/')
    console.log('页面已加载，渲染模型…')
    const options = {
      modelUrl: `snapshot://local/model/${encodeURIComponent(path.basename(modelFile))}`,
      legacy,
      study: process.env.DSAKIKO_STAGE_STUDY || '',
      motionIndex: Number(process.argv[6] || 0),
      motionGroup: process.argv[4] || (legacy ? 'IDLE' : 'IDLE_C'),
      expression: process.argv[5] || ''
    }
    const result = await window.webContents.executeJavaScript(
      `(${renderFrame.toString()})(${JSON.stringify(options)})`
    )
    await mkdir(path.dirname(outputPath), { recursive: true })
    for (const [i, url] of (result.frames ?? []).entries()) {
      await writeFile(outputPath + '.' + i + '.png', Buffer.from(url.split(',')[1], 'base64'))
    }
    await writeFile(outputPath, Buffer.from(result.dataUrl.split(',')[1], 'base64'))
    console.log(
      JSON.stringify({ output: outputPath, width: result.width, height: result.height }, null, 2)
    )
    window.destroy()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    clearTimeout(timeout)
    await rm(sessionDirectory, { recursive: true, force: true })
    app.exit(process.exitCode || 0)
  }
}

void main()
