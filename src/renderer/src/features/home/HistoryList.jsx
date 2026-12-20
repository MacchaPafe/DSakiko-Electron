import { Component, createRef } from 'react'

// 普通记录以完整轮次为单位，避免把一轮中的编辑器、确认卡与操作栏拆开。
const keepOpen = ':focus-within, [aria-expanded="true"], [data-keep-turn], details[open]'

function pageAt(blocks, y) {
  let lo = 0
  let hi = blocks.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (blocks[mid].getBoundingClientRect().bottom <= y) lo = mid + 1
    else hi = mid
  }
  return Math.min(lo, blocks.length - 1)
}

/**
 * @typedef {{items: object[], story?: boolean, initialRow?: () => string|undefined,
 * children: (item: object, index: number) => import('react').ReactNode, onMeasured?: () => void}} WindowProps
 * 只替换远离视口的轮次内容。保留轻量占位块，原滚动容器仍负责惯性、滚动条与键盘。
 */

/** @extends {Component<WindowProps>} */
class HistoryWindow extends Component {
  host = createRef()
  heights = new Map()

  constructor(props) {
    super(props)
    this.size = props.story ? 8 : 4
    // 短记录也保留相同的分块和 key，跨过阈值时不丢失编辑器内的草稿。
    if (props.items.length <= this.size * 4) {
      this.state = { first: 0, last: 3, kept: [] }
      return
    }
    const row = props.initialRow?.()
    const index = row ? props.items.findIndex((group) => group.rows.some((r) => r.id === row)) : -1
    const start = index < 0 ? props.items.length - 1 : index
    const page = Math.floor(start / this.size)
    this.state = { first: Math.max(0, page - 1), last: page + 1, kept: [] }
  }

  componentDidMount() {
    this.list = this.host.current.parentElement
    this.list.addEventListener('scroll', this.measure)
    this.observer = new ResizeObserver(this.measure)
    this.observer.observe(this.list)
    this.observer.observe(this.host.current)
  }

  componentWillUnmount() {
    this.list.removeEventListener('scroll', this.measure)
    this.observer.disconnect()
  }

  // 在 React 替换占位块的前后各测一次。新增的前文高度不应挤动正在读的内容。
  getSnapshotBeforeUpdate(prevProps, prevState) {
    if (prevState === this.state || !this.list.clientHeight) return null
    const list = this.list
    if (list.scrollTop < 1) return { top: true }
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 2) return { bottom: true }
    const blocks = this.host.current.children
    const edge = list.getBoundingClientRect().top
    const block = blocks[pageAt(blocks, edge)]
    const rect = block.getBoundingClientRect()
    return { block, offset: rect.top - edge, height: block.hasChildNodes() ? 0 : rect.height }
  }

  componentDidUpdate(prevProps, prevState, anchor) {
    if (anchor) {
      const list = this.list
      if (anchor.bottom) list.scrollTop = list.scrollHeight
      else if (anchor.top) list.scrollTop = 0
      else if (anchor.block.isConnected) {
        const rect = anchor.block.getBoundingClientRect()
        // 拖动滚动条直接落到未测量的块时，保留它内部的相对位置。
        const ratio = anchor.height ? rect.height / anchor.height : 1
        list.scrollTop += rect.top - list.getBoundingClientRect().top - anchor.offset * ratio
      }
      this.props.onMeasured?.()
    }
    if (prevProps.items.length !== this.props.items.length || anchor) this.measure()
  }

  measure = () => {
    const list = this.list
    if (this.props.items.length <= this.size * 4 || !list.clientHeight) return
    const blocks = this.host.current.children
    const { top, bottom, height } = list.getBoundingClientRect()
    const buffer = Math.max(480, height)
    const first = pageAt(blocks, top - buffer)
    const last = pageAt(blocks, bottom + buffer)
    const state = this.state
    if (first === state.first && last === state.last && !state.kept.length) return
    const kept = []
    const remember = (index) => {
      const block = blocks[index]
      if (!block || (index >= first && index <= last)) return
      if (block.querySelector(keepOpen)) kept.push(index)
      else this.heights.set(index, block.getBoundingClientRect().height)
    }
    for (let i = state.first; i <= state.last; i++) remember(i)
    state.kept.forEach(remember)
    if (first !== state.first || last !== state.last || kept.length !== state.kept.length)
      this.setState({ first, last, kept })
  }

  render() {
    const { items, children, story } = this.props
    const { first, last, kept } = this.state
    const blocks = []
    for (let start = 0; start < items.length; start += this.size) {
      const index = start / this.size
      const active =
        items.length <= this.size * 4 || (first <= index && index <= last) || kept.includes(index)
      const count = Math.min(this.size, items.length - start)
      const height = this.heights.get(index) ?? count * (story ? 110 : 320)
      blocks.push(
        <div className="history-block" key={index} style={active ? undefined : { height }}>
          {active && items.slice(start, start + count).map((item, i) => children(item, start + i))}
        </div>
      )
    }
    return (
      <div className="history-window" ref={this.host}>
        {blocks}
      </div>
    )
  }
}

/** @param {WindowProps} props 短记录沿用原来的渲染和滚动行为。 @returns {import('react').ReactNode} */
export function HistoryList(props) {
  if (!props.items.length) return null
  return <HistoryWindow {...props} />
}
