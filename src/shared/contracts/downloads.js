/** @typedef {{autoResume:boolean,update: 'cdn'|'github', live2d: 'modelscope'|'r2', backgrounds: 'modelscope'|'r2', voice: 'modelscope'|'huggingface', detailed: boolean, prerelease: boolean|null}} DownloadPreferences 下载来源与更新渠道偏好。空的预发布偏好沿用安装版本的默认渠道。 */

export const domesticDownloads = Object.freeze({
  update: 'cdn',
  live2d: 'modelscope',
  backgrounds: 'modelscope',
  voice: 'modelscope'
})
export const internationalDownloads = Object.freeze({
  update: 'github',
  live2d: 'r2',
  backgrounds: 'r2',
  voice: 'huggingface'
})

/** @param {DownloadPreferences} preferences 当前偏好。 @returns {boolean|'mixed'} 简单模式的总开关状态。 */
export function domesticDownloadState(preferences) {
  const entries = Object.entries(domesticDownloads)
  const matching = entries.filter(([key, value]) => preferences[key] === value).length
  if (matching === entries.length) return true
  if (matching === 0) return false
  return 'mixed'
}

/** @param {boolean|null} preference 用户保存的偏好。 @param {string} version 已安装版本。 @returns {boolean} 是否接收预发布。 */
export function acceptsPrereleases(preference, version) {
  return preference ?? version.split('+')[0].includes('-')
}
