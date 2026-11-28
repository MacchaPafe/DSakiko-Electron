import { useId, useLayoutEffect, useState } from 'react'

/**
 * @typedef {object} CommandOption
 * @property {string} id 候选的稳定标识，同时参与匹配。
 * @property {string} label 动作名称。
 * @property {string} [shortcut] 显示在名称左侧的写法。
 * @property {string} [description] 动作说明。
 * @property {string[]} [aliases] 兼容写法或其他搜索关键词。
 * @property {string} [disabledReason] 暂时不可用的原因。
 */

function normalize(value) {
  return value.normalize('NFKC').trim().toLowerCase()
}

function rank(option, query) {
  const names = [option.id, option.shortcut ?? ''].map(normalize)
  const aliases = (option.aliases ?? []).map(normalize)
  const label = normalize(option.label)
  const description = normalize(option.description ?? '')
  if (names.includes(query)) return 0
  if (aliases.includes(query) || label === query) return 1
  if (names.some((name) => name.startsWith(query))) return 2
  if (aliases.some((alias) => alias.startsWith(query))) return 3
  if (label.includes(query)) return 4
  if (description.includes(query)) return 5
  return Infinity
}

function filterOptions(options, query) {
  if (!query) return options
  return options
    .map((option) => ({ option, score: rank(option, query) }))
    .filter(({ score }) => Number.isFinite(score))
    .sort((left, right) => left.score - right.score)
    .map(({ option }) => option)
}

/**
 * 为外部输入框提供命令筛选、选中状态和键盘处理。触发语法与业务回调由调用方提供。
 * @template {CommandOption} Option
 * @param {{open: boolean, query: string, options: Option[], onSelect: (option: Option) => void, onDismiss: () => void}} settings 面板状态。
 * @returns {{open: boolean, id: string, matches: Option[], active: Option|undefined, optionId: (option: Option) => string, inputProps: object, choose: (option?: Option) => void, dismiss: () => void, handleKeyDown: (event: import('react').KeyboardEvent) => boolean}} 可绑定到输入框和面板的状态及操作。
 */
export function useCommandPalette({ open, query, options, onSelect, onDismiss }) {
  const id = useId()
  const [highlight, setHighlight] = useState(null)
  const term = normalize(query)
  const matches = filterOptions(options, term)
  const active =
    (highlight?.term === term && matches.find((option) => option.id === highlight.id)) || matches[0]
  const optionId = (option) => id + '-' + option.id

  function choose(option = active) {
    if (open && option && !option.disabledReason) onSelect(option)
  }

  function dismiss() {
    setHighlight(null)
    onDismiss()
  }

  function handleKeyDown(event) {
    if (!open || event.nativeEvent.isComposing || event.keyCode === 229) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
      return true
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) choose()
      return true
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false
    event.preventDefault()
    if (matches.length) {
      const direction = event.key === 'ArrowDown' ? 1 : -1
      const index = (matches.indexOf(active) + direction + matches.length) % matches.length
      setHighlight({ term, id: matches[index].id })
    }
    return true
  }

  const inputProps = {
    'aria-autocomplete': 'list',
    'aria-haspopup': 'listbox',
    'aria-controls': open ? id : undefined,
    'aria-activedescendant': open && active ? optionId(active) : undefined
  }
  return { open, id, matches, active, optionId, inputProps, choose, dismiss, handleKeyDown }
}

/**
 * 将顶层浮窗定位在指定锚点上方，避开舞台的裁切边界。
 * @param {import('react').RefObject<HTMLElement>} element 带有 popover 属性的浮窗。
 * @param {import('react').RefObject<HTMLElement>} anchor 定位锚点。
 * @param {boolean} open 是否展示。
 * @returns {void}
 */
export function usePopoverAbove(element, anchor, open) {
  useLayoutEffect(() => {
    const popup = element.current
    const source = anchor.current
    if (!open || !popup || !source) return

    function position() {
      const rect = source.getBoundingClientRect()
      const width = Math.min(rect.width, window.innerWidth - 16)
      Object.assign(popup.style, {
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px',
        bottom: window.innerHeight - rect.top + 8 + 'px',
        width: width + 'px',
        maxHeight: Math.min(320, Math.max(0, rect.top - 16)) + 'px'
      })
    }

    position()
    popup.showPopover()
    const resize = new ResizeObserver(position)
    resize.observe(source)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      popup.hidePopover()
      resize.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [element, anchor, open])
}
