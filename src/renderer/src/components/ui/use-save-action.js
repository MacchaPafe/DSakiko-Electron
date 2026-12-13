import { useRef, useState } from 'react'

/**
 * 保存期间阻止同一控件重复提交，界面值仍由正式快照提供。
 * @param {(value:any)=>unknown} submit 提交当前选择，失败时抛出错误。
 * @returns {{saving:boolean,problem:string|null,save:(value:any)=>Promise<void>}} 局部保存状态和入口。
 */
export function useSaveAction(submit) {
  const lock = useRef(false)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState(null)
  async function save(value) {
    if (lock.current) return
    lock.current = true
    setSaving(true)
    setProblem(null)
    try {
      await submit(value)
    } catch (error) {
      setProblem(error.message || '保存失败，请重试。')
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  return { saving, problem, save }
}
