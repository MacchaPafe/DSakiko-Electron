import { copy, fingerprint, requireValue } from '../core/support.js'

/** @typedef {{kind:string, material:string, turnId:string}} TurnReceipt 业务身份由所在字典的键给出。轮次已经被回溯时仍能返回原受理编号。 */

/**
 * 替换操作的源轮次可能已经消失，重试只能用调用者能够再次提交的材料比较。
 * @param {string} replaceId 原轮次。
 * @param {object} options 调用参数。
 * @param {string} [submission] 编辑时提交内容的摘要。
 * @returns {string} 稳定的替换请求摘要。
 */
export function replacementMaterial(replaceId, options, submission) {
  return fingerprint({ replaceId, options, submission })
}

/**
 * 旧版没有区分重新生成和编辑，保留两种历史比较方式的摘要，下一次正常保存时释放多余引用。
 * @param {object} chat 刚读入的对话存档。
 * @returns {void}
 */
export function compactReceipts(chat) {
  const extensions = chat.meta.extensions
  const receipts = extensions.acceptedRequests
  if (!receipts) return
  for (const [id, old] of Object.entries(receipts)) {
    if (old.kind) continue
    const receipt = { kind: 'legacy', material: old.material, turnId: old.turnId }
    if (old.replaceId && old.options) {
      receipt.regenerate = replacementMaterial(old.replaceId, old.options)
      receipt.edit = replacementMaterial(
        old.replaceId,
        old.options,
        old.submissionFingerprint ?? fingerprint(old.input?.content)
      )
    }
    receipts[id] = receipt
  }
  for (const turn of chat.turns) {
    if (receipts[turn.meta.requestId]?.turnId === turn.id)
      delete turn.meta.extensions?.requestFingerprint
  }
}

/**
 * @param {object} chat 当前存档。
 * @param {string} id 业务请求身份。
 * @param {string} kind 操作类型。
 * @param {string} material 仅覆盖提交材料，不包含重试时可能已变化的历史前提。
 * @returns {string|undefined} 已成功受理的轮次编号。
 */
export function acceptedTurn(chat, id, kind, material) {
  const receipts = chat.meta.extensions.acceptedRequests
  if (!receipts || !Object.hasOwn(receipts, id)) return
  const receipt = receipts[id]
  let expected = receipt.material
  if (receipt.kind === 'legacy') {
    if (kind === 'recreateTurn') expected = receipt.regenerate
    if (kind === 'editAndRecreateTurn') expected = receipt.edit
  } else requireValue(receipt.kind === kind, 'request_conflict')
  requireValue(expected === material, 'request_conflict')
  return receipt.turnId
}

/**
 * @param {object} chat 包含私有受理记录的对话。
 * @returns {object} 发布快照不复制或下发随历史增长的去重表。
 */
export function snapshotChat(chat) {
  const extensions = { ...chat.meta.extensions }
  delete extensions.acceptedRequests
  delete extensions.firstTurn
  return copy({ ...chat, meta: { ...chat.meta, extensions } })
}
