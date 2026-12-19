import { useEffect, useState } from 'react'
import { platformHost } from '../../host/platform.js'
import { createLaboratory, deviceExperiments } from './runtime.js'
import { experiments } from './registry.js'
import { LaboratoryContext, useLaboratory } from './context.js'
import './labs.css'

/** @param {object} props 原有主页内容。 @returns {import('react').ReactElement} 偏好就绪后按主页生命周期启停。 */
export function LaboratoryProvider({ children }) {
  const [runtime] = useState(() => {
    const host = platformHost()
    return createLaboratory(experiments, {
      host,
      device: deviceExperiments(host.preferences.device)
    })
  })
  useEffect(() => runtime.start(), [runtime])
  return <LaboratoryContext.Provider value={runtime}>{children}</LaboratoryContext.Provider>
}

/**
 * @param {import('./runtime.js').OverlayProps} props 主页持有的舞台引用。
 * @returns {import('react').ReactElement|null} 只有成功启动的实验才能在舞台上挂载。
 */
export function LaboratoryOverlays({ stage }) {
  const { entries } = useLaboratory()
  const overlays = entries.filter((entry) => entry.Overlay)
  if (!overlays.length) return null
  return (
    <div className="lab-overlays">
      {overlays.map(({ definition, Overlay }) => (
        <Overlay key={definition.id} stage={stage} />
      ))}
    </div>
  )
}
