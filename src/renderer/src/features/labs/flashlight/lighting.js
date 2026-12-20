import { identifyParts, projection, trackFace } from './landmarks.js'

// 顶点数组归模型实例所有。暂时关灯再开时复用映射，换装销毁后一起回收。
const tracked = new WeakMap()

// 为首轮识别加载与模型同一资源目录的部件名称，不向外部站点发送请求。
export async function readParts(model, signal) {
  if (tracked.has(model)) return tracked.get(model)
  const internal = model.internalModel
  const { settings, coreModel } = internal
  const file = settings?.json?.FileReferences?.DisplayInfo
  if (typeof file !== 'string' || !file.endsWith('.cdi3.json') || !coreModel.getModel) return null
  const directory = new URL('.', settings.url)
  const url = new URL(file, directory)
  if (!url.href.startsWith(directory.href)) return null
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok) return null
  const { Parts } = await response.json()
  if (signal.aborted || model.destroyed || !Array.isArray(Parts)) return null
  const result = identifyParts(coreModel.getModel(), Parts)
  tracked.set(model, result)
  return result
}

const response = {
  face: 0.085,
  skin: 0.085,
  left: 0.17,
  right: 0.17,
  nose: 0.09,
  mouth: 0.08,
  hair: 0.12,
  cloth: 0.06
}

export function illumination(group, x, y, light) {
  const xx = (x - light.x) / light.radius,
    yy = (y - light.y) / light.radius
  return (response[group] ?? 0.075) * Math.exp(-2.7 * (xx * xx + yy * yy))
}

// 当前 SDK 的 drawMesh 用原始顶点数组作参数，getModelColor 返回一次绘制的颜色副本。
// 只在此模型实例上叠加局部受光，跳过剪裁遮罩和特殊混合层，保留原本的场景乘色与透明度。
export function illuminate(surface, parts, beam, mark) {
  const { model, app } = surface
  const { renderer, coreModel } = model.internalModel
  const drawables = coreModel.getModel().drawables
  const draw = renderer.drawModel
  const mesh = renderer.drawMesh
  const color = renderer.getModelColor
  let project,
    points,
    light,
    amount = 0
  function drawModel(...args) {
    const rect = app.view.getBoundingClientRect()
    if (rect.width && rect.height) {
      project = projection(model, rect, app.screen)
      points = trackFace(parts, drawables, project)
      light = beam.current
      mark(points)
    } else light = null
    return draw.apply(this, args)
  }
  function drawMesh(...args) {
    const vertices = args[4]
    if (light && !args[7] && !this.getClippingContextBufferForMask() && vertices.length) {
      const group = parts.material.get(vertices)
      let point = points[group]
      if (group === 'face' && points.chin && points.nose) {
        // 下半脸的受光随鼻子与下巴移动，低头时不再依赖固定画布高度。
        point = { x: (points.chin.x + points.nose.x) / 2, y: (points.chin.y + points.nose.y) / 2 }
      }
      if (!point) {
        let x = 0,
          y = 0
        for (let i = 0; i < vertices.length; i += 2) {
          x += vertices[i]
          y += vertices[i + 1]
        }
        point = project((x * 2) / vertices.length, (y * 2) / vertices.length)
      }
      amount = illumination(group, point.x, point.y, light)
    }
    try {
      return mesh.apply(this, args)
    } finally {
      amount = 0
    }
  }
  function getModelColor() {
    const tint = color.call(this)
    if (amount) {
      const [r, g, b] = light.rgb
      tint.R *= 1 + amount * r
      tint.G *= 1 + amount * g
      tint.B *= 1 + amount * b
    }
    return tint
  }
  const methods = { drawModel, drawMesh, getModelColor }
  const originals = new Map(
    Object.keys(methods).map((name) => [name, Object.getOwnPropertyDescriptor(renderer, name)])
  )
  Object.assign(renderer, methods)
  return () => {
    for (const [name, previous] of originals) {
      if (renderer[name] !== methods[name]) continue
      if (previous) Object.defineProperty(renderer, name, previous)
      else delete renderer[name]
    }
  }
}
