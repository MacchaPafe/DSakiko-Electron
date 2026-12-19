/** @typedef {{fps:30|60|90|120, resolution:1|1.5|2, antialias:boolean, lighting:'off'|'ambient'|'full', idleFps:0|15|30}} StageQuality 空闲帧率为 0 表示跟随正常上限。 */
/** @typedef {{preset:'power'|'balanced'|'high'|'custom', custom?:StageQuality}} QualityPreference 预设与上次手动调整的参数一并保留。 */

export const qualityPresets = {
  power: { fps: 30, resolution: 1, antialias: false, lighting: 'off', idleFps: 15 },
  balanced: { fps: 60, resolution: 1.5, antialias: true, lighting: 'ambient', idleFps: 30 },
  high: { fps: 60, resolution: 2, antialias: true, lighting: 'full', idleFps: 0 }
}

export const frameRates = [30, 60, 90, 120]
export const resolutions = [1, 1.5, 2]

function validCustom(value) {
  return (
    value &&
    Object.keys(value).length === 5 &&
    frameRates.includes(value.fps) &&
    resolutions.includes(value.resolution) &&
    typeof value.antialias === 'boolean' &&
    ['off', 'ambient', 'full'].includes(value.lighting) &&
    [0, 15, 30].includes(value.idleFps)
  )
}

/** @param {unknown} value 来自浏览器或桌面偏好文件的值。 @returns {value is QualityPreference} 是否包含可用的完整预设。 */
export function isQualityPreference(value) {
  if (!value || typeof value.preset !== 'string') return false
  if (Object.keys(value).some((key) => key !== 'preset' && key !== 'custom')) return false
  if (value.preset === 'custom') return Boolean(validCustom(value.custom))
  return (
    Object.hasOwn(qualityPresets, value.preset) &&
    (!Object.hasOwn(value, 'custom') || Boolean(validCustom(value.custom)))
  )
}
