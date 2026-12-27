import { useEffect, useState } from 'react'
import { describeDownload } from './download-presentation.js'

/** 只有没有字节计数的活动步骤需要计时，断连时保留最后一次显示。 */
export function useDownloadPresentation(job, offline = false) {
  const [now, tick] = useState(0)
  const timing = !offline && job?.status === 'running' && !!job.download?.step?.duration
  useEffect(() => {
    if (!timing) return
    const interval = setInterval(() => tick(Date.now()), 150)
    return () => clearInterval(interval)
  }, [timing])
  return job && describeDownload(job, now || undefined)
}
