import { useRef, useState } from 'react'

/**
 * 正式值始终由订阅与保存响应维护。只有拖动或等待提交时才暂时覆盖它。
 * @param {number} confirmed 最新已确认值。
 * @param {(value:number)=>Promise<void>} save 写入并按版本接收后端结果。
 * @returns {object} 可绑定到滑块的值、事件和错误提示。
 */
export function useSettingDraft(confirmed, save) {
  const [draft, setDraft] = useState(null)
  const [problem, setProblem] = useState(null)
  const [resetting, setResetting] = useState(false)
  const sequence = useRef(0)
  const queue = useRef(Promise.resolve())
  function change(value) {
    sequence.current++
    setDraft(value)
    setProblem(null)
  }
  function commit(value, reset = false) {
    change(value)
    const id = sequence.current
    if (reset) setResetting(true)
    // 同一控件按松手顺序写入，早先完成的请求不能收掉下一次拖动。
    queue.current = queue.current
      .then(() => save(value))
      .catch((error) => {
        if (id === sequence.current) setProblem(error.message)
      })
      .finally(() => {
        if (id === sequence.current) setDraft(null)
        if (reset) setResetting(false)
      })
    return queue.current
  }
  function cancel() {
    setDraft(null)
  }
  return { value: draft ?? confirmed, problem, resetting, change, commit, cancel }
}
