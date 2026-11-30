import { graceMs, isLegacyBeta, releaseAsset } from './retention.mjs'

/**
 * @param {object} options 账本、线上与候选引用、附件摘要和对象时间。
 * @returns {Promise<{remove: object[], kept: object[]}>} 仅对受管对象生成保留和删除决定。
 */
export async function planCleanup({
  ledger,
  objects,
  protectedKeys,
  expiredCandidateAssets,
  archive,
  archivedHash,
  reserved,
  now
}) {
  const remove = []
  const kept = []
  for (const object of objects) {
    const { Key: key, Size: size, LastModified: modified } = object
    const asset = releaseAsset(key)
    if (!asset) continue
    const item = { key, size }
    if (protectedKeys.has(key)) {
      kept.push({ ...item, reason: '仍有发布或候选引用' })
      continue
    }
    const { version, kind, name } = asset
    const retirement = ledger.retired?.[version]
    const legacy = isLegacyBeta(version, ledger)
    const published = legacy || Number.isFinite(retirement)
    const expired = expiredCandidateAssets.has(key)
    if (published && !legacy && now - retirement < graceMs) {
      kept.push({ ...item, reason: '仍在完整包退役宽限期' })
      continue
    }
    if (!published && !expired && !(now - Date.parse(modified) >= graceMs && reserved.has(key))) {
      kept.push({ ...item, reason: '未到期或缺少可回收记录' })
      continue
    }
    let mirror
    try {
      mirror = await archive(version)
    } catch {
      kept.push({ ...item, reason: '无法核验 GitHub 归档' })
      continue
    }
    if (published || mirror) {
      if (kind === 'exe.blockmap') {
        kept.push({ ...item, reason: '保留已发布 Windows 差分索引' })
        continue
      }
      const hash = await archivedHash(key)
      if (!hash || mirror?.get(name) !== `sha256:${hash}`) {
        kept.push({ ...item, reason: 'GitHub 对应附件缺失或哈希不符' })
        continue
      }
      remove.push({ ...item, reason: legacy ? '测试期历史已退役' : '已在 GitHub 归档' })
    } else {
      remove.push({ ...item, reason: '未发布候选已到期或作废' })
    }
  }
  return { remove, kept }
}
