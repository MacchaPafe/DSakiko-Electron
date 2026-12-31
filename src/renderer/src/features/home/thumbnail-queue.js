// 两个图库共用请求额度。只把观察范围内的卡片放进候选集，避免每帧扫描整个目录。
const limit = 6
const roots = new WeakMap()
const nearby = new Set()
let running = 0
let frame

function schedule() {
  if (frame == null) frame = requestAnimationFrame(dispatch)
}

function release(item) {
  item.controller?.abort()
  item.controller = null
  item.pressed = false
}

function dispatch() {
  frame = null
  const candidates = []
  const bounds = new Map()
  for (const item of nearby) {
    const { root, node } = item
    if (!bounds.has(root)) bounds.set(root, root.getBoundingClientRect())
    const view = bounds.get(root)
    const rect = node.getBoundingClientRect()
    const distance = Math.max(0, view.top - rect.bottom, rect.top - view.bottom)
    const height = Math.min(640, view.height)
    if (!height || !rect.height || distance > height * 1.5) {
      release(item)
      continue
    }
    if (item.controller || distance > height * 0.5) continue
    const focused = node.parentElement?.contains(document.activeElement)
    candidates.push({ item, priority: !distance && (item.pressed || focused) ? -1 : distance })
  }
  // 只有空出的槽位才分配给当前最需要的图片。快速滑过的任务不会积压在网络层。
  candidates.sort((a, b) => a.priority - b.priority)
  for (const { item } of candidates) {
    if (running >= limit) break
    running++
    item.controller = new AbortController()
    item.load(item.controller.signal).finally(() => {
      running--
      schedule()
    })
  }
}

function observeList(root) {
  const items = new Map()
  // 960 是最大保留距离，实际预取和释放边界随滚动容器高度变化。
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = items.get(entry.target)
        if (!item) continue
        if (entry.isIntersecting) nearby.add(item)
        else {
          nearby.delete(item)
          release(item)
        }
      }
      schedule()
    },
    { root, rootMargin: '960px 0px' }
  )
  function prioritize(event) {
    for (const item of nearby) {
      item.pressed = item.node.parentElement?.contains(event.target)
    }
    schedule()
  }
  root.addEventListener('pointerdown', prioritize, { passive: true })
  const resize = new ResizeObserver(schedule)
  resize.observe(root)
  root.addEventListener('scroll', schedule, { passive: true })
  root.addEventListener('focusin', schedule)
  function remove(item) {
    observer.unobserve(item.node)
    items.delete(item.node)
    nearby.delete(item)
    release(item)
    // 搜索过滤会让剩余卡片上移，即使没有滚动或进入观察边界也要重新排位。
    if (items.size) return schedule()
    observer.disconnect()
    resize.disconnect()
    root.removeEventListener('scroll', schedule)
    root.removeEventListener('focusin', schedule)
    root.removeEventListener('pointerdown', prioritize)
    roots.delete(root)
  }
  const list = { items, observer, remove }
  roots.set(root, list)
  return list
}

/**
 * @param {HTMLElement} node 缩略图占位节点。
 * @param {(signal: AbortSignal) => Promise<void>} load 加载并处理占位、错误及释放。信号只表示这次展示已结束。
 * @returns {() => void} 离开列表时撤销候选和当前展示。
 */
export function watchThumbnail(node, load) {
  const root = node.closest('.stage-wardrobe-list,.background-gallery-scroll,.outfit-panel-content')
  const list = roots.get(root) ?? observeList(root)
  const item = { root, node, load, controller: null }
  list.items.set(node, item)
  list.observer.observe(node)
  return () => list.remove(item)
}
