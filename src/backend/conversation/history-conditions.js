import { fingerprint, failure } from '../core/support.js'

/** @typedef {{hash:string, turns:string[]}} HistoryBasis 发送用的内容摘要与按轮次排列的删除依据。 */

function content(message, audio) {
  if (message.kind !== 'assistant') return message
  return {
    ...message,
    parts: message.parts.map((part) => {
      if (part.kind !== 'dialogue') return part
      return {
        ...part,
        lines: part.lines.map((line) => {
          if (line.audio) audio.push([line.id, line.audio.asset.id])
          return {
            id: line.id,
            speakerId: line.speakerId,
            text: line.text,
            translation: line.translation
          }
        })
      }
    })
  }
}

/**
 * 保持轮次身份和顺序。重合成不改变发送上下文，但删除前需要核对即将丢失的音频。
 * @param {import('../../shared/contracts/conversation.js').Chat} chat 当前对话。
 * @returns {HistoryBasis} 仅用于同步，不写入存档。
 */
export function historyBasis(chat) {
  const hashes = []
  const turns = chat.turns.map((turn) => {
    const audio = []
    const messages = turn.messages
      .filter((m) => m.kind !== 'abstract')
      .map((m) => content(m, audio))
    const hash = fingerprint([turn.id, messages])
    hashes.push(hash)
    return fingerprint([hash, audio])
  })
  return { hash: fingerprint(hashes), turns }
}

/** @param {boolean} matches 对比结果。 @param {()=>object} snapshot 冲突时取最新快照。 @param {string} [message] 操作提示。 */
export function checkHistory(
  matches,
  snapshot,
  message = '对话内容已更新，请查看变化后重新确认。'
) {
  if (matches) return
  const error = failure('history_changed', message)
  error.problem.snapshot = snapshot()
  throw error
}

/** @param {object} chat 最新存档。 @param {number} start 首个删除位置。 @param {string[]} expected 用户确认过的范围。 @returns {boolean} 顺序与内容是否均匹配。 */
export function matchesRange(chat, start, expected) {
  if (!Array.isArray(expected) || expected.length !== chat.turns.length - start) return false
  const { turns } = historyBasis(chat)
  return expected.every((value, index) => value === turns[index + start])
}
