import { defaultStageLayout } from '../performance/stage-layout.js'

/** @typedef {{x:number,y:number}} Point 视口中的触点。 */

function edge(x, y, vertices, a, b) {
  return (
    (x - vertices[a]) * (vertices[b + 1] - vertices[a + 1]) -
    (y - vertices[a + 1]) * (vertices[b] - vertices[a])
  )
}

// 只在按下且两个包围盒重合时检查网格，避免每帧读取纹理或从 GPU 回读像素。
function hitsMesh(model, point) {
  const internal = model.internalModel
  const core = internal?.coreModel
  if (!core?.getDrawableVertexIndices || !internal.pixelsPerUnit)
    return !!model.hitTest?.(point.x, point.y)?.length
  const local = model.toModelPosition(point, {})
  const x = (local.x - internal.originalWidth / 2) / internal.pixelsPerUnit
  const y = (internal.originalHeight / 2 - local.y) / internal.pixelsPerUnit
  for (let i = 0; i < core.getDrawableCount(); i++) {
    if (!core.getDrawableDynamicFlagIsVisible(i) || core.getDrawableOpacity(i) < 0.05) continue
    const vertices = core.getDrawableVertices(i)
    const indices = core.getDrawableVertexIndices(i)
    for (let j = 0; j < indices.length; j += 3) {
      const a = indices[j] * 2,
        b = indices[j + 1] * 2,
        c = indices[j + 2] * 2
      const ab = edge(x, y, vertices, a, b)
      const bc = edge(x, y, vertices, b, c)
      if (ab * bc < 0) continue
      const ca = edge(x, y, vertices, c, a)
      if (ca * ab >= 0 && ca * bc >= 0 && ab + bc + ca !== 0) return true
    }
  }
  return false
}

/** @param {object} stage 双人舞台。 @param {Point} point 触点。 @returns {object|undefined} 本次手势的演员。 */
export function actorAt(stage, point) {
  const rect = stage.element.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const matches = []
  for (const actor of stage.actors) {
    const { model, bounds, app } = actor.surface
    if (!model || !bounds || actor.awaitingModel || !actor.modelKey) continue
    const screen = {
      x: ((point.x - rect.left) * app.screen.width) / rect.width,
      y: ((point.y - rect.top) * app.screen.height) / rect.height
    }
    const local = model.toLocal(screen)
    const x = local.x - bounds.left,
      y = local.y - bounds.top
    if (x < 0 || x > bounds.width || y < 0 || y > bounds.height) continue
    const distance = Math.hypot(x - bounds.width / 2, y - bounds.height / 2) * model.scale.x
    matches.push({ actor, model, screen, distance })
  }
  if (matches.length < 2) return matches[0]?.actor
  const hits = matches.filter(({ model, screen }) => hitsMesh(model, screen))
  return (hits.length ? hits : matches).sort((a, b) => a.distance - b.distance)[0].actor
}

function measure(points) {
  const [a, b] = points.values()
  if (!b) return { ...a, distance: 0 }
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

/** @param {object} stage 常驻舞台。 @param {Function} save 持久保存本机镜头。 @returns {Function} 解绑手势并结束复位动画。 */
export function bindStageGestures(stage, save) {
  const element = stage.element
  const points = new Map()
  let drag, frame
  function finishReset() {
    if (frame == null) return
    cancelAnimationFrame(frame)
    frame = null
    for (const actor of stage.actors) actor.restoreLayout()
  }
  function commit() {
    save()
    const mobileAdjusted = stage.actors.some((actor) => actor.hasMobileFrame())
    if (stage.state.mobileAdjusted !== mobileAdjusted) stage.update({ mobileAdjusted })
  }
  function start(event) {
    if (event.button !== 0 || points.size >= 2) return
    const point = { x: event.clientX, y: event.clientY }
    if (!points.size) {
      finishReset()
      const actor = stage.dual ? actorAt(stage, point) : stage.actors[0]
      if (stage.dual && actor) stage.lastModelPress = event.pointerId
      drag =
        actor?.surface.model && !actor.awaitingModel
          ? {
              actor,
              key: actor.mobileKey(),
              origin: point,
              layout: actor.layout(),
              moved: false
            }
          : null
    }
    points.set(event.pointerId, point)
    element.setPointerCapture(event.pointerId)
    if (points.size !== 2) return
    stage.drag = null
    const origin = measure(points)
    const actor = drag?.actor ?? actorAt(stage, origin) ?? actorAt(stage, point)
    if (actor)
      drag = { actor, key: actor.mobileKey(), origin, layout: actor.layout(), moved: false }
    // 单人单指沿用原控制器的触摸互动，第二指落下后只走双指手势。
    event.stopImmediatePropagation()
  }
  function move(event) {
    if (!points.has(event.pointerId)) return
    points.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (!drag || (points.size === 1 && !stage.dual)) return
    const { actor, key, origin, layout } = drag
    if (actor.closed || actor.awaitingModel || actor.mobileKey() !== key) return
    const current = measure(points)
    const dx = current.x - origin.x,
      dy = current.y - origin.y
    if (!drag.moved && Math.hypot(dx, dy, current.distance - origin.distance) <= 4) return
    drag.moved = true
    const scale =
      points.size === 2 ? (layout.scale * current.distance) / origin.distance : layout.scale
    stage.moveActor(stage.actors.indexOf(actor), dx, dy, { ...layout, scale })
  }
  function end(event) {
    if (!points.has(event.pointerId)) return
    if (event.type === 'pointerup') move(event)
    points.delete(event.pointerId)
    // 双指抬起有先后，剩余的一指不能让角色突然跳回原点。
    drag = null
    if (!points.size) commit()
  }
  function reset() {
    finishReset()
    const targets = stage.actors
      .filter((actor) => actor.hasMobileFrame())
      .map((actor) => {
        const key = actor.mobileKey()
        actor.mobileLayouts.values.delete(key)
        return {
          actor,
          key,
          from: actor.layout(),
          to: defaultStageLayout(actor.surface.adapter.version)
        }
      })
    commit()
    const start = performance.now()
    const immediate = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    function animate(now) {
      const t = immediate ? 1 : Math.min(1, Math.max(0, (now - start) / 250))
      for (const { actor, key, from, to } of targets) {
        if (actor.closed || actor.mobileKey() !== key || !actor.surface.model) continue
        const value = { ...to }
        for (const field of Object.keys(to))
          value[field] += (from[field] - to[field]) * (1 - t) ** 3
        actor.surface.stageLayout = value
        actor.surface.fit()
      }
      frame = t < 1 ? requestAnimationFrame(animate) : null
    }
    animate(start)
  }
  stage.resetMobileCamera = reset
  element.addEventListener('pointerdown', start, true)
  element.addEventListener('pointermove', move)
  element.addEventListener('pointerup', end)
  element.addEventListener('pointercancel', end)
  element.addEventListener('lostpointercapture', end)
  return () => {
    cancelAnimationFrame(frame)
    stage.resetMobileCamera = null
    element.removeEventListener('pointerdown', start, true)
    element.removeEventListener('pointermove', move)
    element.removeEventListener('pointerup', end)
    element.removeEventListener('pointercancel', end)
    element.removeEventListener('lostpointercapture', end)
  }
}
