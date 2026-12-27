import { useEffect, useEffectEvent, useRef } from 'react'
import { trackSheetHistory } from './sheet-history.js'

// 原生 dialog、popover 及输入法各自处理返回，浏览器支持时也接收系统返回手势。
/**
 * @param {boolean} enabled 是否有可收起的界面。
 * @param {(target?: number) => boolean|void} dismiss 只退出最上层，切换记录档位时返回 true。
 * @param {{snap: number, choose: Function}|null} sheet 普通对话中的记录栏。
 * @returns {void}
 */
export function useMobileBack(enabled, dismiss, sheet) {
  const close = useEffectEvent(dismiss)
  const history = useRef(null)
  const fallback = !!sheet && document.documentElement.hasAttribute('data-miui')
  const move = useEffectEvent((target) => {
    if (!sheet) return
    // 前进或原生弹窗占用返回时，仅同步已到达的记录档位，不重复压入历史。
    if (target > sheet.snap || !enabled) return sheet.choose(target)
    // 键盘或其它上层界面消费了这次返回，保留记录栏自己的档位。
    if (!dismiss(target)) history.current?.sync(sheet.snap)
  })
  useEffect(() => {
    if (!fallback) return
    history.current = trackSheetHistory(window, move)
    return () => {
      history.current.dispose()
      history.current = null
    }
  }, [fallback])
  const snap = sheet?.snap
  useEffect(() => {
    if (fallback) history.current.sync(snap)
  }, [fallback, snap])

  useEffect(() => {
    if (!enabled) return
    const root = document.documentElement
    if (root.hasAttribute('data-android')) root.dataset.backActive = ''
    let watcher
    function arm() {
      watcher = new window.CloseWatcher()
      watcher.onclose = () => {
        arm()
        close()
      }
    }
    function key(event) {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector('dialog[open],:popover-open')
      )
        return
      event.preventDefault()
      close()
    }
    if (window.CloseWatcher && !fallback && !document.documentElement.hasAttribute('data-android'))
      arm()
    else window.addEventListener('keydown', key)
    return () => {
      delete root.dataset.backActive
      watcher?.destroy()
      window.removeEventListener('keydown', key)
    }
  }, [enabled, fallback])
}
