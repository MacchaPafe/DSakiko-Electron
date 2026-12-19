/**
 * 合并后端全局活跃对话与当前窗口本地状态，得到每个正在首次生成回复的对话阶段。
 * @param {import('./home-flow.js').HomeState} state 主页状态快照。
 * @returns {Record<string, 'sending' | 'generation' | 'speech' | 'presentation'>} 对话 ID 到当前阶段的映射。
 */
export function resolveActiveChatPhases(state) {
  const phases = { ...(state.activeChats ?? {}) }
  for (const chatId of state.pendingChatIds ?? []) {
    if (!phases[chatId]) phases[chatId] = 'sending'
  }
  const snapshot = state.snapshot
  const snapshotChatId = snapshot?.chat?.id
  if (snapshotChatId) {
    const activeExecution = snapshot.activeTurnId
      ? snapshot.executions.find((item) => item.turnId === snapshot.activeTurnId)
      : null
    if (activeExecution?.state === 'running') {
      let phase = activeExecution.phase ?? 'generation'
      if (snapshot.activity === 'presenting' && phase === 'generation') phase = 'presentation'
      phases[snapshotChatId] = phase
    } else if (
      snapshot.activeTurnId &&
      activeExecution &&
      activeExecution.state !== 'running' &&
      !(state.pendingChatIds ?? []).includes(snapshotChatId)
    ) {
      // 用户点击停止后 snapshot 可能早于全局活动订阅到达，优先立刻撤下加载动画。
      delete phases[snapshotChatId]
    }
  }
  return phases
}
