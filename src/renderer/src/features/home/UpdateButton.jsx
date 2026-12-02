import { ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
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
      size="icon"
      className="home-update-button"
      aria-label={status}
      aria-haspopup="dialog"
      title={status}
      onClick={onClick}
    >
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
    </Button>
  )
}
