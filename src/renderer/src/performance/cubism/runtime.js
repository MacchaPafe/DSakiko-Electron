import { Ticker } from 'pixi.js'
import { reportFrontendError } from '../../host/report-error.js'

// 两个 SDK 在模块求值时就检查自己的全局变量。只在首个对应版本的模型需要时导入。
let legacy
let modern
let fallback

function loadScript(path) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = new URL(import.meta.env.BASE_URL + path, document.baseURI).href
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Live2D 运行库加载失败'))
    document.head.append(script)
  })
}

function diagnose(engine, reason) {
  // 只在本页留下引擎标识和故障种类，不记录模型地址、租约或用户偏好。
  const state = document.documentElement.dataset
  state.cubismCore = engine
  if (reason) state.cubismFallback = reason
  else delete state.cubismFallback
}

async function startJavaScript(reason) {
  await loadScript('cubism/core5/live2dcubismcore.min.js')
  const core = window.Live2DCubismCore
  // 官方脚本还会异步初始化堆。先验证入口，再让已启动的 Pixi 使用新的 Core。
  for (let i = 0; i < 50; i++) {
    try {
      if (core.Version.csmGetVersion()) {
        diagnose('js', reason)
        return
      }
    } catch {
      // 运行库尚未准备好。
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Live2D JS Core 初始化失败')
}

function fallbackToJavaScript(reason) {
  fallback ??= startJavaScript(reason).catch((error) => {
    fallback = undefined
    throw error
  })
  return fallback
}

async function startModern() {
  try {
    const { loadWasmCore } = await import('./wasm.js')
    window.Live2DCubismCore = await loadWasmCore()
    diagnose('wasm')
  } catch (error) {
    await fallbackToJavaScript(error.name)
  }
  const sdk = await import('pixi-live2d-display/cubism4')
  sdk.Live2DModel.registerTicker(Ticker)
  if (!fallback) installRecovery(sdk)
  return sdk
}

async function startLegacy() {
  await loadScript('live2d.min.js')
  const sdk = await import('pixi-live2d-display/cubism2')
  sdk.Live2DModel.registerTicker(Ticker)
  return sdk
}

/**
 * 同一页面的舞台共用运行库。请求取消只影响调用者，不会中断其他角色的初始化。
 * @param {'v2'|'v3'} version 模型版本。
 * @returns {Promise<typeof import('pixi-live2d-display')>} 该版本的显示组件。
 */
export function displayRuntime(version) {
  if (version === 'v2') {
    legacy ??= startLegacy().catch((error) => {
      legacy = undefined
      throw error
    })
    return legacy
  }
  modern ??= startModern().catch((error) => {
    modern = undefined
    throw error
  })
  return modern
}

// 仅捕获计算核心自身的故障。文件校验失败、纹理错误、租约过期和取消都沿用原有处理。
function isTrap(error) {
  return error instanceof WebAssembly.RuntimeError || error instanceof WebAssembly.LinkError
}

function installRecovery(sdk) {
  const factory = sdk.Live2DFactory
  const pipeline = factory.live2DModelMiddlewares
  // 在 SDK 创建内部模型的边界重试，保留已开始的纹理加载和当前 settings。
  async function withRecovery(context, next) {
    if (fallback) await fallback
    try {
      await next()
    } catch (error) {
      if (!isTrap(error) || context.internalModel) throw error
      await fallbackToJavaScript('create')
      await factory.createInternalModel(context, () => {})
    }
    const { internalModel: internal, live2dModel: model } = context
    const core = internal.coreModel
    if (!core.getModel().wasm) return
    const update = core.update
    let recovering = false
    core.update = function guardedUpdate() {
      if (recovering) return
      try {
        update.call(this)
      } catch (error) {
        if (!isTrap(error)) throw error
        recovering = true
        // 渲染循环是同步的。重建期间保留上一帧，避免同一异常逐帧触发。
        void rebuildCore(sdk, internal, model).catch((failure) => {
          if (model.destroyed) return
          diagnose('error', 'update')
          reportFrontendError('renderer.live2d', failure)
        })
      }
    }
  }
  const index = pipeline.indexOf(factory.createInternalModel)
  if (index < 0) throw new Error('不兼容的 Live2D 加载流程')
  pipeline.splice(index, 0, withRecovery)
}

async function rebuildCore(sdk, internal, model) {
  await fallbackToJavaScript('update')
  if (model.destroyed) return
  // 通过原加载链重新取得 moc，优先命中 IndexedDB，正常播放不在内存里保留第二份原始文件。
  const settings = internal.settings
  const bytes = await sdk.Live2DLoader.load({
    settings,
    url: settings.moc,
    type: 'arraybuffer',
    target: model
  })
  if (model.destroyed) return
  const holder = internal.coreModel
  const previous = holder.getModel()
  const replacement = sdk.Live2DFactory.findRuntime(settings).createCoreModel(bytes)
  const next = replacement.getModel()
  try {
    next.parameters.values.set(previous.parameters.values)
    next.parts.opacities.set(previous.parts.opacities)
    replacement.update()
  } catch (error) {
    replacement.release()
    replacement.__moc.release()
    throw error
  }
  // pixi-live2d-display 0.4 的渲染器、物理和动作共用同一个 CubismModel。
  // 只迁移底层模型与缓存的数组视图，保留当前动作、参数索引和纹理。
  const oldMoc = internal.__moc
  internal.__moc = replacement.__moc
  holder._model = next
  holder._parameterValues = next.parameters.values
  holder._partOpacities = next.parts.opacities
  holder._parameterMaximumValues = next.parameters.maximumValues
  holder._parameterMinimumValues = next.parameters.minimumValues
  delete holder.update
  previous.release()
  oldMoc.release()
}
