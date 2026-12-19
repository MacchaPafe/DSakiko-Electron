// 仅使用本页写入的两个档位，不跨越舞台所在的原始记录。
function level(state) {
  const value = state?.dsakikoSheet
  return value === 1 || value === 2 ? value : 0
}

/**
 * 小米浏览器暴露了 CloseWatcher，却把系统返回直接交给页面历史。
 * @param {Window} browser 当前窗口。
 * @param {(target: number) => void} move 用户前进或后退到的档位。
 * @returns {{sync: (snap: number) => void, dispose: () => void}} 同步手动切换并释放监听。
 */
export function trackSheetHistory(browser, move) {
  const { history } = browser
  let desired = level(history.state)
  let rewinding = false
  function sync(snap) {
    desired = snap
    if (rewinding) return
    const current = level(history.state)
    if (current > desired) {
      // 手动下拉、点按收起均复用原记录。等待异步回退结束后再处理快速连续切换。
      rewinding = true
      history.go(desired - current)
      return
    }
    for (let i = current + 1; i <= desired; i++) {
      history.pushState({ ...history.state, dsakikoSheet: i }, '')
    }
  }
  function pop(event) {
    if (rewinding) {
      rewinding = false
      sync(desired)
      return
    }
    const target = level(event.state)
    if (target === desired) return
    desired = target
    move(target)
  }
  browser.addEventListener('popstate', pop)
  return { sync, dispose: () => browser.removeEventListener('popstate', pop) }
}
