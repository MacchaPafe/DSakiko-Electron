import { useEffect, useState, useSyncExternalStore } from 'react'
import { stageQuality, qualityValues } from '../../performance/stage-quality.js'
import { neutralLight } from './scene-light.js'

/** @param {object} stage 常驻舞台控制器引用。 @returns {object} 已解码背景与暂时预览各自的环境光入口。 */
export function useSceneLight(stage) {
  const [scene, setScene] = useState(null)
  const [preview, setPreview] = useState(null)
  const current = preview ?? scene ?? neutralLight
  const quality = stageQuality()
  const { lighting } = qualityValues(useSyncExternalStore(quality.subscribe, quality.getSnapshot))
  useEffect(() => {
    let light = current
    if (lighting === 'off') light = neutralLight
    if (lighting === 'ambient') light = { ...current, direction: 0 }
    stage.current?.setSceneLight(light)
  }, [stage, current, lighting])
  return { setScene, setPreview, dim: Math.min(0.13, 0.035 + current.luminance * 0.17) }
}
