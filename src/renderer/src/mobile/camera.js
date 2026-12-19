import { useEffect, useRef } from 'react'
import { optionalPlatform } from '../host/platform.js'
import { mobileFrame } from './geometry.js'
import { StageLayouts } from '../performance/stage-layout.js'

// 不将手机缩放写进桌面镜头或对话存档。只在松手和离开时保存。
function readLayouts(preference) {
  const layouts = new StageLayouts()
  try {
    const entries = JSON.parse(optionalPlatform()?.preferences.device.getItem(preference) ?? '[]')
    for (const [key, value] of entries.slice(-48)) {
      if (
        typeof key === 'string' &&
        [value.scale, value.offsetX, value.offsetY].every(Number.isFinite)
      )
        layouts.set(key, value)
    }
  } catch {
    /* 损坏的偏好不阻止舞台启动。 */
  }
  return layouts
}

/** @param {object} stage 常驻舞台引用。 @param {boolean} active 手机布局。 @param {string} speaker 发言者。 @param {boolean} dual 双人舞台。 @param {boolean} story 横屏剧情。 @returns {void} */
export function useMobileCamera(stage, active, speaker, dual, story) {
  const focus = useRef(null)
  useEffect(() => {
    if (!active) return
    const controller = stage.current
    const element = controller.element
    // 沿用旧键保存普通构图，剧情首次使用独立默认值。旋转或键盘改变尺寸不会切换偏好。
    const preference = story ? 'mobile.storyCamera' : 'mobile.camera'
    const layouts = readLayouts(preference)
    const actor = controller.actors[0]
    const original = actor.layouts
    actor.layouts = layouts
    function sync() {
      if (!actor.layoutScope && actor.surface.model && actor.modelKey) {
        actor.surface.stageLayout = actor.layouts.get(actor.modelKey, actor.surface.adapter.version)
      }
    }
    sync()
    function save() {
      try {
        optionalPlatform()?.preferences.device.setItem(
          preference,
          JSON.stringify([...layouts.values].slice(-48))
        )
      } catch {
        /* 本机空间不足时仅保留当前会话。 */
      }
    }
    const points = new Map()
    let pinch
    function distance() {
      const [a, b] = points.values()
      return Math.hypot(a.x - b.x, a.y - b.y)
    }
    function start(event) {
      if (controller.dual || event.pointerType !== 'touch' || !actor.surface.model) return
      points.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (points.size < 2) return
      controller.drag = null
      element.setPointerCapture(event.pointerId)
      pinch = { distance: Math.max(1, distance()), layout: actor.layout(), model: actor.modelKey }
      event.stopImmediatePropagation()
    }
    function move(event) {
      if (!points.has(event.pointerId)) return
      points.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (points.size === 2 && pinch?.model === actor.modelKey && pinch) {
        actor.applyLayout({
          ...pinch.layout,
          scale: (pinch.layout.scale * distance()) / pinch.distance
        })
      }
    }
    function end(event) {
      points.delete(event.pointerId)
      if (points.size < 2) pinch = null
      save()
    }
    function saveToolbar(event) {
      if (event.target.closest('.stage-toolbar')) save()
    }
    const parent = element.parentElement
    parent.addEventListener('click', saveToolbar)
    element.addEventListener('pointerdown', start, true)
    element.addEventListener('pointermove', move)
    element.addEventListener('lostpointercapture', end)
    window.addEventListener('pagehide', save)
    return () => {
      parent.removeEventListener('click', saveToolbar)
      element.removeEventListener('pointerdown', start, true)
      element.removeEventListener('pointermove', move)
      element.removeEventListener('lostpointercapture', end)
      window.removeEventListener('pagehide', save)
      save()
      controller.drag = null
      actor.layouts = original
      if (!controller.closed) sync()
    }
  }, [active, stage, story])
  useEffect(() => {
    if (!active) return
    const controller = stage.current
    for (const [index, actor] of controller.actors.entries()) {
      const surface = actor.surface
      surface.mobileFrame = (options) =>
        mobileFrame({
          ...options,
          story,
          secondary:
            options.height > options.width &&
            dual &&
            !!focus.current &&
            controller.slots?.[index]?.id !== focus.current
        })
      surface.fit()
    }
    return () => {
      for (const actor of controller.actors) {
        actor.surface.mobileFrame = null
        if (!controller.closed) actor.surface.fit()
      }
    }
  }, [active, stage, dual, story])
  useEffect(() => {
    if (!active || !dual) {
      focus.current = null
      return
    }
    // 略过很快交替的短句，不追逐每一行切换镜头。
    const controller = stage.current
    const timer = setTimeout(() => {
      focus.current = speaker
      for (const actor of controller.actors) actor.surface.fit()
    }, 360)
    return () => clearTimeout(timer)
  }, [active, stage, dual, speaker])
}
