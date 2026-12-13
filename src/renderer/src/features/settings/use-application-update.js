import { useEffect, useState } from 'react'
import { platformHost } from '../../host/platform.js'

/**
 * 主页和设置页共用主进程的更新状态，包括界面订阅前已完成的检查。
 * @returns {{update: import('../../../../main/updates/controller.js').UpdateSnapshot | null, readError: string}} 当前快照和读取错误。
 */
export function useApplicationUpdate() {
  const [update, setUpdate] = useState(null)
  const [readError, setReadError] = useState('')

  useEffect(() => {
    const host = platformHost().updates
    if (!host) return
    let mounted = true
    let receivedUpdate = false
    const unsubscribe = host.subscribe((snapshot) => {
      receivedUpdate = true
      setReadError('')
      setUpdate(snapshot)
    })
    void host
      .run('state')
      .then(({ result, problem }) => {
        if (!mounted || receivedUpdate) return
        if (problem) setReadError(problem.message)
        else setUpdate(result)
      })
      .catch((failure) => {
        if (mounted && !receivedUpdate) setReadError(failure.message)
      })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  return { update, readError }
}
