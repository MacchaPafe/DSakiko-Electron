import { useLayoutEffect, useRef } from 'react'
import { usePopoverAbove } from './use-command-palette.js'
import './command-palette.css'

/**
 * @param {{anchor: import('react').RefObject<HTMLElement>, label: string, palette: ReturnType<import('./use-command-palette.js').useCommandPalette>}} props 外部输入框控制的命令面板。
 * @returns {import('react').ReactElement} 候选浮层，键盘焦点保留在输入框。
 */
export function CommandPalette({ anchor, label, palette }) {
  const element = useRef(null)
  const { open, dismiss } = palette
  const activeId = palette.active && palette.optionId(palette.active)
  usePopoverAbove(element, anchor, open)
  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])
  useLayoutEffect(() => {
    if (!open) return
    function dismissOutside(event) {
      if (!element.current?.contains(event.target) && !anchor.current?.contains(event.target))
        dismiss()
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [anchor, dismiss, open])

  function keepInputFocus(event) {
    event.preventDefault()
  }

  function syncVisibility(event) {
    if (open && event.newState === 'closed') dismiss()
  }

  function renderOption(option) {
    const active = option.id === palette.active?.id
    return (
      <div
        className="command-palette-option"
        key={option.id}
        id={palette.optionId(option)}
        role="option"
        aria-selected={active}
        aria-disabled={Boolean(option.disabledReason) || undefined}
        onClick={() => palette.choose(option)}
      >
        {option.shortcut && <span className="command-palette-shortcut">{option.shortcut}</span>}
        <span className="command-palette-details">
          <strong>{option.label}</strong>
          {(option.disabledReason || option.description) && (
            <span>{option.disabledReason || option.description}</span>
          )}
        </span>
      </div>
    )
  }

  return (
    <div
      className="command-palette"
      popover="manual"
      ref={element}
      onMouseDown={keepInputFocus}
      onToggle={syncVisibility}
    >
      <div id={palette.id} className="command-palette-list" role="listbox" aria-label={label}>
        {palette.matches.map(renderOption)}
      </div>
      {!palette.matches.length && <p role="status">没有匹配的命令</p>}
      {palette.matches.length > 0 && (
        <div className="command-palette-footer" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>↵</kbd> 执行
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      )}
    </div>
  )
}
