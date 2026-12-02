const labels = {
  unavailable: '当前构建不支持应用内更新。',
  checking: '正在检查更新…',
  downloading: '正在下载更新',
  preparing: '正在验证和准备更新',
  ready: '更新已就绪',
  empty: '当前渠道暂无可用更新',
  current: '当前已是最新版本。'
}

/** @param {object|null} update 宿主更新快照。 @returns {string} 设置页和侧栏共用的更新状态。 */
export function formatUpdateStatus(update) {
  const label = labels[update?.phase]
  if (!label) return ''
  const parts = [label]
  if (update.version) parts.push(`v${update.version}`)
  if (update.phase === 'downloading' && Number.isFinite(update.percent)) {
    parts.push(`· ${Math.floor(update.percent)}%`)
  }
  return parts.join(' ')
}
