import { isDeepStrictEqual } from 'node:util'

/**
 * @typedef {import('../../shared/contracts/conversation.js').ConversationSnapshot} ConversationSnapshot
 */

/**
 * 复用相同的历史前缀与后缀。比较内容可以识别保留轮次 ID 的编辑和补录音频。
 * @param {ConversationSnapshot} previous 上次发布的完整状态。
 * @param {ConversationSnapshot} next 本次发布的完整状态。
 * @returns {object} 运行状态、发生变化的聊天资料与要替换的历史片段。
 */
export function conversationDelta(previous, next) {
  const { chat, ...state } = next
  const { turns, revision, ...header } = chat
  const { turns: before, revision: previousChatRevision, ...previousHeader } = previous.chat
  const limit = Math.min(before.length, turns.length)
  let start = 0
  while (start < limit && isDeepStrictEqual(before[start], turns[start])) start++
  let tail = 0
  while (
    tail < limit - start &&
    isDeepStrictEqual(before[before.length - tail - 1], turns[turns.length - tail - 1])
  )
    tail++

  const update = { kind: 'conversation-delta', baseRevision: previous.revision, state }
  // 纯进度更新沿用客户端已有的指纹，避免每次重复传输全量列表。
  if (isDeepStrictEqual(state.history, previous.history)) delete state.history
  if (revision !== previousChatRevision) update.chatRevision = revision
  if (!isDeepStrictEqual(header, previousHeader)) update.header = header
  if (start !== before.length || start !== turns.length)
    update.history = {
      start,
      remove: before.length - start - tail,
      turns: turns.slice(start, turns.length - tail)
    }
  return update
}
