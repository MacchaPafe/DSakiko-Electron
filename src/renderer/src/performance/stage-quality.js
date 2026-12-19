import { isQualityPreference, qualityPresets } from '../../../shared/contracts/stage-quality.js'
import { optionalPlatform } from '../host/platform.js'

/** @typedef {import('../../../shared/contracts/stage-quality.js').StageQuality} StageQuality */
/** @typedef {import('../../../shared/contracts/stage-quality.js').QualityPreference} QualityPreference */

function initialPreference(device, mobile) {
  const preset = mobile ? 'balanced' : 'high'
  try {
    const saved = JSON.parse(device?.getItem('stageQuality') ?? 'null')
    if (isQualityPreference(saved)) return saved
    // 旧版只在用户切换过光照时写入。保留显式选择，未设置的设备采用各端默认档。
    const legacy = device?.getItem('stageLighting')
    if (legacy === 'false' || (mobile && legacy === 'true')) {
      return {
        preset: 'custom',
        custom: { ...qualityPresets[preset], lighting: legacy === 'false' ? 'off' : 'full' }
      }
    }
  } catch {
    // 本地存储损坏时先用安全的默认值，下一次手动保存会替换损坏项。
  }
  return { preset }
}

/** @param {QualityPreference} preference 当前选择。 @returns {StageQuality} 对应的完整参数。 */
export function qualityValues(preference) {
  return preference.preset === 'custom' ? preference.custom : qualityPresets[preference.preset]
}

/**
 * @param {import('../host/platform.js').PreferenceStore} device 当前安装或浏览器的偏好存储。
 * @param {boolean} mobile 触屏 WebUI 默认使用均衡档。
 * @returns {{startupAntialias:boolean, getSnapshot:()=>QualityPreference, subscribe:(listener:()=>void)=>()=>void, save:(change:Partial<StageQuality>|Pick<QualityPreference,'preset'>)=>Promise<void>}} 同一页面的设置与所有舞台共用一份已保存快照。
 */
export function createStageQuality(device, mobile) {
  let preference = initialPreference(device, mobile)
  const listeners = new Set()
  return {
    // WebGL 上下文创建后不可更改抗锯齿，整次会话都沿用启动值。
    startupAntialias: qualityValues(preference).antialias,
    getSnapshot: () => preference,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async save(change) {
      const values = qualityValues(preference)
      let next
      if (change.preset) {
        next = { ...preference, preset: change.preset }
        if (next.preset === 'custom') next.custom ??= values
      } else {
        next = { preset: 'custom', custom: { ...values, ...change } }
      }
      if (!isQualityPreference(next)) throw new Error('不支持这组画质参数。')
      try {
        await device.saveItem('stageQuality', JSON.stringify(next))
      } catch {
        throw new Error('未能保存画质设置，请重试。')
      }
      preference = next
      for (const listener of listeners) listener()
    }
  }
}

let current

/** @returns {ReturnType<typeof createStageQuality>} 在宿主完成偏好加载后首次创建。 */
export function stageQuality() {
  if (!current) {
    const host = optionalPlatform()
    const mobile =
      !host?.windowControls &&
      (document.documentElement.hasAttribute('data-mobile') ||
        window.matchMedia('(pointer: coarse)').matches)
    current = createStageQuality(host?.preferences.device, mobile)
  }
  return current
}
