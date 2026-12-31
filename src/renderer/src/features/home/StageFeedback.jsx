import { useEffect, useState } from 'react'
import { LoaderCircle, ShieldAlert, WifiOff } from 'lucide-react'
import { optionalPlatform } from '../../host/platform.js'
import { connectionNotice } from '../../android/connectivity.js'

/** @param {{connected:boolean,computer:object}} props 独立于重试次数的顶栏状态。 */
export function NetworkLabel({ connected, computer }) {
  const [label, setLabel] = useState('')
  useEffect(() => {
    const notice = connectionNotice(setLabel)
    function sync() {
      let problem =
        {
          identity: '需要核对电脑身份',
          certificate_time: '请检查设备时间',
          tls: '未能建立安全连接'
        }[computer.issue] ?? ''
      if (computer.retained) problem = '需要重新授权'
      notice.change({
        connected,
        problem,
        automatic: computer.automatic,
        network: window.dsNetwork,
        elapsed: computer.disconnectedAt == null ? 0 : performance.now() - computer.disconnectedAt
      })
    }
    sync()
    window.addEventListener('android-network', sync)
    return () => {
      notice.clear()
      window.removeEventListener('android-network', sync)
    }
  }, [connected, computer, computer.issue, computer.automatic])
  if (!label) return null
  return (
    <button
      type="button"
      className="connection-label"
      aria-label={label + '，电脑连接'}
      onClick={() => window.dispatchEvent(new Event('android-switch'))}
    >
      {computer.issue ? (
        <ShieldAlert size={16} />
      ) : (
        <WifiOff className="connection-icon" size={16} aria-hidden="true" />
      )}
      <span role="status">{label}</span>
    </button>
  )
}

/** @param {{offline:boolean,actor:object}} props 只显示真实传输计数，不估算加载时间。 */
export function StageWait({ offline, actor }) {
  const [expanded, setExpanded] = useState(false)
  const [progress, setProgress] = useState(null)
  useEffect(() => {
    if (!expanded) return
    const update = () => setProgress(optionalPlatform()?.offline?.progress?.(actor.loadingAsset))
    update()
    const timer = setInterval(update, 250)
    return () => clearInterval(timer)
  }, [expanded, actor.loadingAsset])
  let text = progress ? '正在下载模型' : '正在加载模型'
  if (offline && progress) text = '下载已暂停'
  return (
    <button
      type="button"
      className="stage-wait"
      aria-label={text}
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <LoaderCircle className="stage-spinner" size={24} />
      {expanded && (
        <>
          <span>{text}</span>
          {progress?.total > 0 && <progress value={progress.done} max={progress.total} />}
        </>
      )}
    </button>
  )
}
