import { Volume2, VolumeX } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'

/**
 * @param {{sound: {muted: boolean, toggle: () => void}, story?: boolean}} props 当前设备的播放开关。
 * @returns {import('react').ReactElement} 两种布局下同一项本地控制。
 */
export function StageMuteButton({ sound, story = false }) {
  const Icon = sound.muted ? VolumeX : Volume2
  const props = {
    className: 'stage-mute',
    'aria-label': '本机静音',
    'aria-pressed': sound.muted,
    title: sound.muted ? '恢复本机舞台声音' : '静音本机舞台语音和背景音乐，不影响语音合成',
    onClick: sound.toggle
  }
  if (story)
    return (
      <button {...props}>
        <Icon aria-hidden="true" />
        <span>{sound.muted ? '已静音' : '静音'}</span>
      </button>
    )
  return (
    <Button {...props} variant="ghost" size="icon">
      <Icon aria-hidden="true" />
    </Button>
  )
}
