import { useSyncExternalStore } from 'react'
import { useMobileLayout } from '../../mobile/layout.js'
import { Mic, VolumeX, Ellipsis } from 'lucide-react'

/** @param {object} props 声轨订阅源与本机播放状态。 @returns {import('react').ReactElement} 仅此节点订阅采样，记录和舞台共用时钟。 */
export function SpeechSignalView({ signal, muted, recording, pending }) {
  const mobile = useMobileLayout()
  const path = useSyncExternalStore(signal.subscribe, signal.getSnapshot)
  if (recording) return <Mic size={15} aria-label="正在录音" />
  if (muted && mobile) return null
  if (muted) return <VolumeX size={15} aria-label="本机静音" />
  if (!path && pending) return <Ellipsis size={18} aria-label="正在合成语音" />
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 108 20"
      width={path ? 108 : 44}
      height="20"
      data-speech={path ? 'active' : 'idle'}
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    >
      <path d={path ?? 'M3 10h20m10 0h14m10 0h47'} />
    </svg>
  )
}
