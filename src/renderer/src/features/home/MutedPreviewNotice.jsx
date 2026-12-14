/**
 * @param {{onPlay: () => void}} props 用户明确要求出声时才解除静音。
 * @returns {import('react').ReactElement} 当前台词下的提示。
 */
export function MutedPreviewNotice({ onPlay }) {
  return (
    <div className="muted-preview-notice" role="status">
      <span>本机已静音</span>
      <button type="button" onClick={onPlay}>
        解除静音并播放
      </button>
    </div>
  )
}
