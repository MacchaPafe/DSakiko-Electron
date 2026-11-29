import { useCallback, useEffect, useMemo, useState } from 'react'

/** 抽签揭晓后在舞台上停留展示的时长（毫秒），便于看清结果后再自动切回输入框。 */
export const LOTTERY_HOLD_MS = 3250

/**
 * @typedef {{
 *   item: object | null,
 *   pendingCount: number,
 *   chatId: string | null,
 *   dismiss: (id: string) => void
 * }} ActiveInteractionState 当前处于舞台前台的唯一互动状态。
 */

/**
 * 构建工具调用顺序表，用于让提问与抽签严格按出现先后排队展示。
 * @param {object} chat 当前对话数据。
 * @returns {Map<string, number>} 以 `[turnId, callId]` 序列化字符串为键的顺序表。
 */
function buildToolOrder(chat) {
  const order = new Map()
  for (const turn of chat.turns) {
    for (const message of turn.messages) {
      for (const part of message.parts ?? []) {
        if (part.kind === 'tool-call') {
          order.set(JSON.stringify([turn.id, part.callId]), order.size)
        }
      }
    }
  }
  return order
}

/**
 * @param {{turnId: string, callId: string}} source 工具调用来源定位。
 * @returns {string} 唯一键。
 */
function sourceKey(source) {
  return JSON.stringify([source.turnId, source.callId])
}

/**
 * 选出当前对话中应当展示在前台的互动项，并在抽签揭晓停留结束后自动收起。
 * @param {object} state 首页会话状态。
 * @param {number} now 抽签揭晓时钟时间戳。
 * @returns {ActiveInteractionState} 当前待展示的互动卡片状态与手动关闭回调。
 */
export function useActiveInteraction(state, now) {
  const [dismissedIds, setDismissedIds] = useState(() => new Set())
  const dismiss = useCallback((id) => {
    if (!id) return
    setDismissedIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }, [])

  const chat = state.snapshot?.chat ?? null
  const selection = useMemo(() => {
    if (!chat) return { item: null, pendingCount: 0 }
    const order = buildToolOrder(chat)
    const lotteries = (chat.meta.lotteries ?? []).filter(
      (item) => !item.cancelled && order.has(sourceKey(item.source))
    )
    const pendingQuestions = (state.questions ?? []).filter(
      (q) => q.chatId === chat.id && order.has(sourceKey(q.source))
    )
    const pendingLotteries = lotteries.filter((l) => !l.result || l.revealAt > now)
    const pending = [...pendingQuestions, ...pendingLotteries].sort(
      (a, b) => order.get(sourceKey(a.source)) - order.get(sourceKey(b.source))
    )
    if (pending.length > 0) {
      return { item: pending[0], pendingCount: pending.length }
    }
    // 仅对刚刚揭晓且尚未手动收起的抽签短暂停留展示；旧对话的历史抽签不再重新弹出。
    const recentLottery = [...lotteries]
      .reverse()
      .find(
        (l) =>
          Boolean(l.result) &&
          !dismissedIds.has(l.id) &&
          Number.isFinite(l.revealAt) &&
          l.revealAt + LOTTERY_HOLD_MS > now
      )
    return { item: recentLottery ?? null, pendingCount: 0 }
  }, [chat, state.questions, now, dismissedIds])

  const activeItem = selection.item
  const holdLotteryId =
    activeItem && activeItem.kind !== 'question' && activeItem.result && activeItem.revealAt <= now
      ? activeItem.id
      : null
  const holdRevealAt = holdLotteryId ? activeItem.revealAt : null

  useEffect(() => {
    if (!holdLotteryId || !Number.isFinite(holdRevealAt)) return
    const remaining = Math.max(0, holdRevealAt + LOTTERY_HOLD_MS - Date.now())
    const timer = setTimeout(() => dismiss(holdLotteryId), remaining)
    return () => clearTimeout(timer)
  }, [holdLotteryId, holdRevealAt, dismiss])

  return {
    item: activeItem,
    pendingCount: selection.pendingCount,
    chatId: chat?.id ?? null,
    dismiss
  }
}
