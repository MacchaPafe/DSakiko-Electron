/**
 * 合并宿主窗口与页面可见性。最后一个观察者离开时解除原生监听，重新挂载后重新读取窗口。
 * @param {{readVisible:()=>Promise<boolean>, watchVisible:(listener:(visible:boolean)=>void)=>()=>void, page:Document, view:Window}} sources 窗口及页面事件。
 * @returns {import('./platform.js').PlatformHost['lifecycle']} 可见性控制绘制，失焦本身不停止播放。
 */
export function createLifecycle({ readVisible, watchVisible, page, view }) {
  const listeners = new Set()
  let windowVisible = true
  let generation = 0
  let stop
  function snapshot() {
    const visible = windowVisible && !page.hidden
    return { visible, foreground: visible && page.hasFocus() }
  }
  let state = snapshot()
  function refresh() {
    const next = snapshot()
    if (state.visible === next.visible && state.foreground === next.foreground) return
    state = next
    for (const listener of listeners) listener(state)
  }
  function start() {
    const initial = ++generation
    let changed = false
    stop = watchVisible((value) => {
      if (initial !== generation) return
      changed = true
      windowVisible = value
      refresh()
    })
    page.addEventListener('visibilitychange', refresh)
    view.addEventListener('focus', refresh)
    view.addEventListener('blur', refresh)
    state = snapshot()
    // 查询比事件晚到，或已进入下一次挂载时，不能把舞台重新唤醒。
    void readVisible()
      .then((value) => {
        if (changed || initial !== generation) return
        windowVisible = value
        refresh()
      })
      .catch(() => {})
  }
  function subscribe(listener) {
    if (!listeners.size) start()
    listeners.add(listener)
    listener(state)
    return () => {
      if (!listeners.delete(listener) || listeners.size) return
      generation++
      stop()
      page.removeEventListener('visibilitychange', refresh)
      view.removeEventListener('focus', refresh)
      view.removeEventListener('blur', refresh)
    }
  }
  return { subscribe, getState: () => state }
}

/** 后台仍按正常周期续租。休眠可能暂停定时器，窗口重新可见时立刻核对一次。 */
export function renewOnVisible(lifecycle, assets) {
  let visible = lifecycle.getState().visible
  return lifecycle.subscribe((next) => {
    if (!visible && next.visible) void assets.renewResources().catch(() => {})
    visible = next.visible
  })
}
