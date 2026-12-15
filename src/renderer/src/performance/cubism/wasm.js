const decoder = new TextDecoder()

/** @returns {Promise<object>} 适配 pixi-live2d-display 0.4 的 Cubism Core。 */
export async function loadWasmCore() {
  // 放在加载入口内，CI 可以直接用 Node 校验同一套适配接口，不需要 Vite 或浏览器。
  const files = import.meta.glob('./core.wasm', { query: '?url', import: 'default', eager: true })
  const url = files['./core.wasm']
  if (!url || typeof WebAssembly === 'undefined')
    throw new DOMException('核心不可用', 'NotSupportedError')
  let bytes
  if (url.startsWith('data:')) {
    const binary = atob(url.slice(url.indexOf(',') + 1))
    bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  } else {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new DOMException('核心下载失败', 'NetworkError')
    bytes = await response.arrayBuffer()
  }
  return createWasmCore(await WebAssembly.compile(bytes))
}

function text(memory, offset) {
  const bytes = new Uint8Array(memory.buffer)
  const end = bytes.indexOf(0, offset)
  if (end < 0) throw new Error('模型字符串不完整')
  return decoder.decode(bytes.subarray(offset, end))
}

function allocate(api, size, alignment) {
  const pointer = api.aligned_alloc(alignment, Math.ceil(size / alignment) * alignment)
  if (!pointer) throw new WebAssembly.RuntimeError('模型内存不足')
  return pointer
}

/** @typedef {{api:WebAssembly.Exports, pointer:number}} WasmMoc 持有单个模型的私有内存。 */

// 所有分配都在建立数组视图之前完成，避免 memory.grow 使 Pixi 正在使用的视图失效。
/** @param {Model} model 当前实例。 @param {WasmMoc} moc 已校验并还原的模型文件。 */
function initialize(model, { api, pointer }) {
  const size = api.csmGetSizeofModel(pointer)
  const ptr = allocate(api, size, 16)
  const canvas = allocate(api, 20, 4)
  const m = api.csmInitializeModelInPlace(pointer, ptr, size)
  if (!m) throw new Error('无法初始化模型')
  model.api = api
  model.pointer = m
  const b = api.memory.buffer
  api.csmReadCanvasInfo(m, canvas, canvas + 8, canvas + 16)
  const [CanvasWidth, CanvasHeight, CanvasOriginX, CanvasOriginY, PixelsPerUnit] = new Float32Array(
    b,
    canvas,
    5
  )
  model.canvasinfo = { CanvasWidth, CanvasHeight, CanvasOriginX, CanvasOriginY, PixelsPerUnit }
  // C 接口按组返回连续数组或各网格的指针表。逐帧只更新原地数据。
  function group(kind) {
    const get = (key) => api['csmGet' + kind + key](m)
    const count = get('Count')
    const view = (key, Type = Float32Array, n = 1) => new Type(b, get(key), count * n)
    const ids = Array.from(view('Ids', Uint32Array), (off) => text(api.memory, off))
    const arrays = (key, counts, Type, n = 1) =>
      Array.from(view(key, Uint32Array), (p, j) => new Type(b, p, counts[j] * n))
    return { info: { count, ids }, view, arrays }
  }
  const parameters = group('Parameter')
  const parts = group('Part')
  const drawables = group('Drawable')
  model.parameters = {
    ...parameters.info,
    values: parameters.view('Values'),
    minimumValues: parameters.view('MinimumValues'),
    maximumValues: parameters.view('MaximumValues'),
    defaultValues: parameters.view('DefaultValues')
  }
  model.parts = { ...parts.info, opacities: parts.view('Opacities') }
  const vertexCounts = drawables.view('VertexCounts', Int32Array)
  const maskCounts = drawables.view('MaskCounts', Int32Array)
  const indexCounts = drawables.view('IndexCounts', Int32Array)
  model.drawables = {
    ...drawables.info,
    vertexCounts,
    indexCounts,
    maskCounts,
    vertexPositions: drawables.arrays('VertexPositions', vertexCounts, Float32Array, 2),
    vertexUvs: drawables.arrays('VertexUvs', vertexCounts, Float32Array, 2),
    masks: drawables.arrays('Masks', maskCounts, Int32Array),
    indices: drawables.arrays('Indices', indexCounts, Uint16Array),
    dynamicFlags: drawables.view('DynamicFlags', Uint8Array),
    constantFlags: drawables.view('ConstantFlags', Uint8Array),
    drawOrders: drawables.view('DrawOrders', Int32Array),
    renderOrders: drawables.view('RenderOrders', Int32Array),
    opacities: drawables.view('Opacities'),
    textureIndices: drawables.view('TextureIndices', Int32Array),
    multiplyColors: drawables.view('MultiplyColors', Float32Array, 4),
    screenColors: drawables.view('ScreenColors', Float32Array, 4),
    resetDynamicFlags() {
      api.csmResetDrawableDynamicFlags(m)
    }
  }
}

class Model {
  wasm = true
  static fromMoc(moc) {
    const model = new Model()
    initialize(model, moc)
    return model
  }
  update() {
    this.api.csmUpdateModel(this.pointer)
  }
  release() {
    this.api = null
    this.parameters = null
    this.parts = null
    this.drawables = null
  }
}

/**
 * 各角色只共享编译结果。每次加载都新建实例，随模型和视图一起由 GC 回收。
 * @param {WebAssembly.Module} compiled 已编译的本地核心。
 * @returns {object} Pixi 使用的核心接口。
 */
export function createWasmCore(compiled) {
  let log
  function instantiate() {
    const { exports: api } = new WebAssembly.Instance(compiled, {
      env: { log: (offset) => log?.(text(api.memory, offset)) },
      // 单线程 libc 的锁等待路径，浏览器不提供阻塞等待。52 是 WASI ENOSYS。
      wasi_snapshot_preview1: { poll_oneoff: () => 52 }
    })
    api.initLogging()
    return api
  }
  const version = instantiate().csmGetVersion()
  if (version !== 0x5010000) throw new Error('不兼容的 Cubism Core 版本')
  class Moc {
    static fromArrayBuffer(buffer) {
      const api = instantiate()
      const size = buffer.byteLength
      const pointer = allocate(api, size, 64)
      const bytes = new Uint8Array(buffer)
      new Uint8Array(api.memory.buffer, pointer, size).set(bytes)
      if (!api.csmHasMocConsistency(pointer, size)) throw new Error('模型文件校验失败')
      // 校验可能原地改写文件。用原始字节重新构建，同时保持缓存副本不变。
      new Uint8Array(api.memory.buffer, pointer, size).set(bytes)
      if (api.csmReviveMocInPlace(pointer, size) !== pointer) throw new Error('模型文件无法解析')
      const moc = new Moc()
      moc.api = api
      moc.pointer = pointer
      return moc
    }
    _release() {
      this.api = null
    }
  }
  const check = (bit) => (flags) => (flags & (1 << bit)) !== 0
  return {
    Moc,
    Model,
    Version: { csmGetVersion: () => version },
    Logging: {
      csmGetLogFunction: () => log,
      csmSetLogFunction: (fn) => {
        log = fn
      }
    },
    Utils: {
      hasBlendAdditiveBit: check(0),
      hasBlendMultiplicativeBit: check(1),
      hasIsDoubleSidedBit: check(2),
      hasIsInvertedMaskBit: check(3),
      hasIsVisibleBit: check(0),
      hasVisibilityDidChangeBit: check(1),
      hasOpacityDidChangeBit: check(2),
      hasDrawOrderDidChangeBit: check(3),
      hasRenderOrderDidChangeBit: check(4),
      hasVertexPositionsDidChangeBit: check(5)
    }
  }
}
