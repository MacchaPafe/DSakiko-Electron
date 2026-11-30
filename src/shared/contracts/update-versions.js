const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/

/** @param {string} version 发布版本号。 @returns {string} 验证后的版本号。 */
export function releaseVersion(version) {
  if (!pattern.test(version ?? '')) throw new Error('版本号应形如 0.1.0 或 0.1.0-beta.1。')
  return version
}

/** @param {string} left 待比较版本。 @param {string} right 基准版本。 @returns {number} 版本顺序。 */
export function compareVersion(left, right) {
  const a = pattern.exec(releaseVersion(left))
  const b = pattern.exec(releaseVersion(right))
  for (let i = 1; i <= 4; i += 1) {
    if (a[i] === b[i]) continue
    if (a[i] === undefined) return 1
    if (b[i] === undefined) return -1
    return BigInt(a[i]) < BigInt(b[i]) ? -1 : 1
  }
  return 0
}
