// 部件语言取自 cdi3。不要用 ArtMesh 编号猜部位，同一角色换装后编号也可能改变。
function classify(label) {
  const name = label.replace(/^[*\s]+/, '').trim()
  if (/^(輪郭|顔輪郭|face outline|face base)$/iu.test(name)) return 'face'
  if (/^(左目|目L|eye[ _-]?l|left eye)$/iu.test(name)) return 'left'
  if (/^(右目|目R|eye[ _-]?r|right eye)$/iu.test(name)) return 'right'
  if (/^(鼻|nose)$/iu.test(name)) return 'nose'
  if (/^(口|開き口|mouth)$/iu.test(name)) return 'mouth'
  if (/^(前髪|サイド髪|横髪|ツインテール|三つ編み|後ろ髪|.*hair)$/iu.test(name)) return 'hair'
  if (/^(衣装|服|衣服|胴|胸|襟|スカート|clothes|outfit)$/iu.test(name)) return 'cloth'
  if (/^(首|左耳|右耳|左手|右手|頬|neck)$/iu.test(name)) return 'skin'
}

function box(vertices) {
  let l = Infinity,
    r = -Infinity,
    t = -Infinity,
    b = Infinity,
    bottom = 0
  for (let i = 0; i < vertices.length; i += 2) {
    const x = vertices[i],
      y = vertices[i + 1]
    if (y < b) {
      b = y
      bottom = i
    }
    l = Math.min(l, x)
    r = Math.max(r, x)
    t = Math.max(t, y)
  }
  return {
    x: (l + r) / 2,
    y: (t + b) / 2,
    bottom,
    area: (r - l) * (t - b),
    contains: (p) => p.x >= l && p.x <= r && p.y >= b && p.y <= t
  }
}

// 在一次同步操作里分别关闭各组，Cubism 更新期间没有绘制。恢复实际参数和部件后才交还模型。
export function identifyParts(raw, labels) {
  const { parts, parameters, drawables: d } = raw
  const groups = new Map()
  for (const item of labels) {
    if (typeof item?.Name !== 'string') continue
    const group = classify(item.Name)
    if (!group) continue
    const index = parts.ids.indexOf(item.Id)
    if (index < 0) continue
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(index)
  }
  if (!groups.size) return null
  const opacities = parts.opacities.slice()
  const values = parameters.values.slice()
  const hits = {}
  try {
    parameters.values.set(parameters.defaultValues)
    parts.opacities.fill(1)
    raw.update()
    const baseline = d.opacities.slice()
    for (const [group, indices] of groups) {
      for (const i of indices) parts.opacities[i] = 0
      raw.update()
      const meshes = []
      for (let i = 0; i < baseline.length; i++) {
        if (baseline[i] - d.opacities[i] > 0.05 && d.vertexPositions[i].length >= 6) meshes.push(i)
      }
      hits[group] = meshes
      for (const i of indices) parts.opacities[i] = 1
    }
    raw.update()
    const bounds = new Map()
    for (const i of Object.values(hits).flat()) bounds.set(i, box(d.vertexPositions[i]))
    for (const list of Object.values(hits))
      list.sort((a, b) => bounds.get(b).area - bounds.get(a).area)
    const anchors = {}
    for (const group of ['left', 'right', 'nose', 'mouth']) {
      const mesh = hits[group]?.[0]
      if (mesh !== undefined) anchors[group] = mesh
    }
    const eyes = [anchors.left, anchors.right].map((i) => bounds.get(i))
    if (!eyes.every(Boolean)) return null
    const face = hits.face?.find((i) => {
      const region = bounds.get(i)
      return (
        eyes.every(region.contains) &&
        (anchors.nose === undefined || region.contains(bounds.get(anchors.nose)))
      )
    })
    if (face !== undefined) {
      anchors.chin = face
      if (anchors.mouth !== undefined && !bounds.get(face).contains(bounds.get(anchors.mouth)))
        delete anchors.mouth
    }
    const material = new Map()
    for (const group of ['cloth', 'skin', 'face', 'hair', 'mouth', 'nose', 'left', 'right']) {
      for (const i of hits[group] ?? []) material.set(d.vertexPositions[i], group)
    }
    return { material, anchors, bottom: bounds.get(face)?.bottom }
  } finally {
    parts.opacities.set(opacities)
    parameters.values.set(values)
    raw.update()
  }
}

// 与 Cubism4InternalModel 绘制使用相同的模型单位、Y 轴方向和两级 Pixi 变换。
export function projection(model, rect, screen) {
  const internal = model.internalModel
  const transform = model.worldTransform.clone().append(internal.localTransform)
  const unit = internal.pixelsPerUnit
  const origin = transform.apply({ x: internal.originalWidth / 2, y: internal.originalHeight / 2 })
  const sx = rect.width / screen.width,
    sy = rect.height / screen.height
  return (x, y) => ({
    x: rect.left + (origin.x + (transform.a * x - transform.c * y) * unit) * sx,
    y: rect.top + (origin.y + (transform.b * x - transform.d * y) * unit) * sy
  })
}

export function trackFace(parts, drawables, project) {
  const points = {}
  for (const [name, index] of Object.entries(parts.anchors)) {
    const vertices = drawables.vertexPositions[index]
    if (name === 'chin') points.chin = project(vertices[parts.bottom], vertices[parts.bottom + 1])
    else {
      const { x, y } = box(vertices)
      points[name] = project(x, y)
    }
  }
  return points
}
