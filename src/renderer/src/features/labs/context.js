import { createContext, useContext, useSyncExternalStore } from 'react'
export const LaboratoryContext = createContext(null)
/** @returns {object} 实验运行状态由主页持有，关闭设置不会停止已启用的实验。 */
export function useLaboratory() {
  const laboratory = useContext(LaboratoryContext)
  const entries = useSyncExternalStore(laboratory.subscribe, laboratory.getSnapshot)
  return { entries, change: laboratory.change }
}
