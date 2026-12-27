import { ArrowDown, ArrowUp, Download } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { useDownloadPresentation } from './use-download-presentation.js'
import { formatUpdateStatus } from '../settings/update-status.js'

/** @param {object} props 当前更新与打开设置的回调。 @returns {import('react').ReactElement|null} 侧栏更新入口。 */
export function UpdateButton({ update, onClick }) {
  if (!['downloading', 'preparing', 'ready'].includes(update?.phase)) return null
  const ready = update.phase === 'ready'
  const spinning = !ready && (update.phase === 'preparing' || !Number.isFinite(update.percent))
  let progress = 100
  if (spinning) progress = 28
  else if (!ready) progress = Math.min(100, Math.max(0, update.percent))
  const Icon = ready ? ArrowUp : ArrowDown
  const status = formatUpdateStatus(update)
  return (
    <Button
      variant="ghost"
      className="home-update-button"
      aria-label={status}
      aria-haspopup="dialog"
      title={status}
      onClick={onClick}
    >
      <span className="home-update-symbol">
        <svg
          className="size-7 home-update-ring"
          viewBox="0 0 28 28"
          aria-hidden="true"
          data-spinning={spinning}
        >
          <g fill="none" stroke="currentColor" strokeWidth="2" transform="rotate(-90 14 14)">
            <circle cx="14" cy="14" r="11.5" opacity=".24" />
            <circle
              cx="14"
              cy="14"
              r="11.5"
              pathLength="100"
              strokeDasharray={`${progress} 100`}
              strokeLinecap="round"
            />
          </g>
        </svg>
        <Icon className="size-3.5 home-update-arrow" aria-hidden="true" />
      </span>
      {ready ? '更新就绪' : '应用更新'}
      {!ready && !spinning && <span>{Math.floor(progress)}%</span>}
    </Button>
  )
}

/** @param {object} props 当前下载任务与打开下载中心的操作。 @returns {import('react').ReactElement|null} 可直接进入详情的任务状态。 */
export function DownloadButton({ downloads, onClick }) {
  const { count, single } = downloads
  const job = useDownloadPresentation(single)
  if (!count) return null
  const percent = job?.progress?.percent
  const showProgress = single?.status === 'running' && Number.isFinite(percent)
  const details = job?.status ?? count + ' 项待处理'
  return (
    <Button
      variant="ghost"
      className="home-downloads"
      aria-label="下载中心"
      title={'下载中心 · ' + details}
      aria-description={details}
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <Download size={16} />
      <span className="home-download-label">下载中心</span>
      <span className="home-download-count">{count}</span>
      <span className="home-download-detail">{details}</span>
      {showProgress && !single.download?.step && <span>{percent}%</span>}
      {showProgress && (
        <span aria-hidden="true" className="home-download-line" style={{ width: percent + '%' }} />
      )}
    </Button>
  )
}
