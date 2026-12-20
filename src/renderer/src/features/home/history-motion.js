const clamp = (value) => Math.max(0, Math.min(1, value))

// 台词和底板在同一进度停稳，之后才交接不同换行的两份文字。
const landing = 0.76

function smoothStep(progress, start, end) {
  const t = clamp((progress - start) / (end - start))
  return t * t * (3 - 2 * t)
}

/** @param {HTMLElement} panel 已排版的记录。 @param {string} key 完整台词身份。 @returns {HTMLElement|null} 整句可见时才能交接，避免滚动至另一行。 */
export function visibleLine(panel, key) {
  const list = panel.querySelector('.history-scroll')
  if (!key || !list?.clientHeight) return null
  const line = Array.from(list.querySelectorAll('[data-line-key]')).find(
    (item) => item.dataset.lineKey === key
  )
  if (!line?.querySelector('.history-bubble') || line.querySelector('textarea')) return null
  const viewport = list.getBoundingClientRect()
  const rect = line.getBoundingClientRect()
  if (!rect.height || rect.top < viewport.top - 1 || rect.bottom > viewport.bottom + 1) return null
  return line
}

// 使用正在逐字显示的原节点作为飞行层。两端只测量一次，临近落点再交给不同换行的消息气泡。
function measureFlight(panel, source, key) {
  const line = visibleLine(panel, key)
  if (!source || !line || source.dataset.lineKey !== key) return null
  const original = source.style.transform
  source.style.transform = 'none'
  const text = source.querySelector('.subtitle-text')
  const range = document.createRange()
  range.selectNodeContents(text)
  const from = text.getBoundingClientRect()
  const textWidth = Math.max(range.getBoundingClientRect().width, 1)
  const anchor = source.getBoundingClientRect()
  source.style.transform = original
  const to = line.querySelector('.history-bubble').getBoundingClientRect()
  const scale = Math.max(0.53, Math.min(0.76, (panel.clientWidth - 72) / textWidth))
  const x = to.left + 10 - anchor.left - (from.left - anchor.left) * scale
  const y = to.top + 8 - anchor.top - (from.top - anchor.top) * scale
  const list = panel.querySelector('.history-scroll')
  const top = list.scrollTop
  // 只在滚动事件中核对落点，避免逐帧在写入面板样式后强制同步排版。
  let moved = false
  function checkScroll() {
    moved = Math.abs(list.scrollTop - top) > 2
  }
  list.addEventListener('scroll', checkScroll)
  line.dataset.landing = 'true'
  const clear = () => {
    list.removeEventListener('scroll', checkScroll)
    delete line.dataset.landing
    line.style.removeProperty('opacity')
    source.style.removeProperty('transform')
    source.style.removeProperty('--flight-shadow')
  }
  return {
    clear,
    render(p) {
      if (!line.isConnected || source.dataset.lineKey !== key || moved) return false
      const travel = clamp(p / landing)
      const t = 1 - (1 - travel) ** 1.5
      // 面板逐渐接替台词的深色衬底，浅色主题下避免带着黑影落入气泡。
      const shadow = clamp(p * 4) * (1 - smoothStep(p, 0.46, 0.86))
      source.style.setProperty('--flight-shadow', shadow)
      source.style.transform =
        'translate3d(' +
        x * t +
        'px,' +
        (y * t - 18 * Math.sin(Math.PI * t)) +
        'px,0) scale(' +
        (1 + (scale - 1) * t) +
        ')'
      const blend = smoothStep(p, landing, 0.81)
      source.style.opacity = String(1 - blend)
      if (p === 1) {
        clear()
      } else {
        line.dataset.landing = 'true'
        line.style.opacity = String(blend)
      }
      return true
    }
  }
}

/** @param {HTMLElement} stage 常驻舞台。 @param {object} options 当前可见行、布局和运动偏好。 @returns {object} 可反向和销毁的镜头，不改变 Pixi 缓冲尺寸。 */
export function createHistoryMotion(stage, { key, reduced, mobile = false }) {
  const panel = stage.querySelector('.history-panel')
  const source = stage.querySelector('.home-subtitle')
  const canvas = stage.querySelector('.home-canvas')
  const bottom = stage.querySelector('.home-bottom')
  let flight = !reduced && panel && key ? measureFlight(panel, source, key) : null
  const available = panel.offsetLeft / Math.max(1, stage.clientWidth)
  const crowded = canvas.classList.contains('two-actors') && available < 0.55
  const shift = crowded
    ? 0
    : Math.min(stage.clientWidth * 0.24, (stage.clientWidth - panel.offsetLeft) / 2)
  function render(p) {
    bottom?.style.setProperty('--caption-shade', 1 - p)
    if (canvas && !mobile)
      canvas.style.transform = p
        ? 'translate3d(' + -shift * p + 'px,0,0) scale(' + (1 - 0.12 * p) + ')'
        : ''
    if (flight && !flight.render(p)) {
      flight.clear()
      flight = null
    }
    if (!flight && source) source.style.opacity = String(1 - clamp(p * 2.6))
    if (mobile) {
      stage.dataset.historyProgress = p.toFixed(3)
      panel.style.setProperty('--other-lines', flight ? smoothStep(p, 0.63, 0.99) : 1)
      return
    }
    if (panel) {
      // 让底板在台词移动中段就开始显现，途中换句或丢失落点也不切换曲线。
      panel.style.opacity = String(smoothStep(p, 0.21, 0.98))
      const offset = 16 * (1 - smoothStep(p, 0.21, landing))
      panel.style.transform = offset ? 'translate3d(' + offset + 'px,0,0)' : ''
      panel.style.setProperty('--other-lines', flight ? smoothStep(p, 0.63, 0.99) : 1)
    }
    stage.dataset.historyProgress = p.toFixed(3)
  }
  function clear() {
    flight?.clear()
    source?.style.removeProperty('opacity')
    canvas?.style.removeProperty('transform')
    panel?.style.removeProperty('opacity')
    panel?.style.removeProperty('transform')
    panel?.style.removeProperty('--other-lines')
    bottom?.style.removeProperty('--caption-shade')
    delete stage.dataset.historyProgress
  }
  return { render, clear }
}
