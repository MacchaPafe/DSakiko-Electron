import { useEffect, useRef } from 'react'
import { optionalPlatform } from '../host/platform.js'
import { bindStageGestures } from './stage-gestures.js'
import { mobileFrame } from './geometry.js'
import { StageLayouts } from '../performance/stage-layout.js'

// 不将手机缩放写进桌面镜头或对话存档。只在松手和离开时保存。
function readLayouts(store, preference) {
  const layouts = new StageLayouts()
  try {
    const entries = JSON.parse(store?.getItem(preference) ?? '[]')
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
    // 普通舞台和剧情采用不同键。键盘改变视口时仍使用同一套本机构图。
    const preferences = optionalPlatform()?.preferences
    // 剧场 ID 只在所属电脑内唯一。backend 是按电脑隔离的本机存储，绝不下发站位。
    const store = dual ? preferences?.backend : preferences?.device
    let preference = story ? 'mobile.storyCamera' : 'mobile.camera'
    if (dual) preference = story ? 'mobile.theatreStoryCamera' : 'mobile.theatreCamera'
    const layouts = readLayouts(store, preference)
    const actors = [...controller.actors]
    for (const actor of actors) {
      actor.mobileLayouts = layouts
      actor.restoreLayout()
    }
    controller.publishActors()
    function save() {
      try {
        store?.setItem(preference, JSON.stringify([...layouts.values].slice(-48)))
      } catch {
        /* 本机空间不足时仅保留当前会话。 */
      }
    }
    const unbind = bindStageGestures(controller, save)
    window.addEventListener('pagehide', save)
    return () => {
      unbind()
      window.removeEventListener('pagehide', save)
      save()
      controller.drag = null
      for (const actor of actors) {
        actor.mobileLayouts = null
        actor.restoreLayout()
      }
    }
  }, [active, stage, story, dual])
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
