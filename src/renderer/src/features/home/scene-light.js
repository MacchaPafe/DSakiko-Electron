const limit = (value, min, max) => Math.min(max, Math.max(min, value))
const cache = new Map()

/** @typedef {{tint:number[],direction:number,luminance:number}} SceneLight 原图的环境乘色、左右光差与亮度。 */
export const neutralLight = { tint: [1, 1, 1], direction: 0, luminance: 0.6 }

/** @param {Uint8ClampedArray} data 原图低分辨率像素。 @param {number} width 采样宽度。 @returns {SceneLight} 稳健均值，忽略透明边缘及过饱和灯牌。 */
export function sceneLight(data, width) {
  const rgb = [0, 0, 0]
  const sides = [0, 0]
  const weights = [0, 0]
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 210) continue
    const r = data[i] / 255
    const g = data[i + 1] / 255
    const b = data[i + 2] / 255
    const spread = Math.max(r, g, b) - Math.min(r, g, b)
    const weight = Math.max(0, 1 - spread * 1.35)
    const side = (i / 4) % width < width / 2 ? 0 : 1
    const lum = r * 0.25 + g * 0.62 + b * 0.13
    weights[side] += weight
    sides[side] += lum * weight
    rgb[0] += r * weight
    rgb[1] += g * weight
    rgb[2] += b * weight
  }
  const count = weights[0] + weights[1]
  if (!count || count < (data.length / 4) * 0.13) return neutralLight
  const luminance = (sides[0] + sides[1]) / count
  const contrast =
    Math.min(...weights) < count * 0.2 ? 0 : sides[1] / weights[1] - sides[0] / weights[0]
  const direction =
    Math.abs(contrast) < 0.13
      ? 0
      : Math.sign(contrast) * limit((Math.abs(contrast) - 0.09) * 2, 0, 0.38)
  const strength = limit((0.55 - luminance) * 0.36, 0, 0.15)
  // 环境温度优先取红蓝差，草地与树冠的绿色不直接压到肤色上。
  const warmth = limit(((rgb[0] - rgb[2]) / count) * 0.48, -0.092, 0.085)
  const base = 1 - strength
  const tint = [
    base + Math.min(0, warmth),
    base - Math.abs(warmth) * 0.53,
    base - Math.max(0, warmth)
  ]
  return { tint, direction, luminance }
}

/** @param {HTMLImageElement} image 已解码的背景。 @param {string} id 资源内容身份。 @returns {SceneLight} 缓存数字，不持有图片和访问地址。 */
export function sampleBackdrop(image, id) {
  if (cache.has(id)) return cache.get(id)
  try {
    const sample = document.createElement('canvas')
    sample.width = 40
    sample.height = 24
    const context = sample.getContext('2d', { willReadFrequently: true })
    context.drawImage(image, 0, 0, 40, 24)
    const value = sceneLight(context.getImageData(0, 0, 40, 24).data, 40)
    cache.set(id, value)
    if (cache.size > 96) cache.delete(cache.keys().next().value)
    return value
  } catch {
    // 部分宿主的图片可展示但禁止读像素，不能阻塞背景切换。
    return neutralLight
  }
}
