import { useState } from 'react'
import {
  AudioLines,
  Check,
  ChevronLeft,
  ChevronRight,
  Mic,
  SlidersHorizontal,
  X
} from 'lucide-react'
import { useModalDialog } from '../../components/ui/use-modal-dialog.js'
import { AddAttachments } from './AttachmentList.jsx'
import { ToolMenu, QuickTools, ThinkingPicker } from './ToolControls.jsx'
import './mobile-input-tools.css'

/** @param {object} props 使用桌面选择器已消歧的选项，在当前面板内完成模型切换。 */
export function MobileModels({
  options,
  current,
  display,
  change,
  thinking,
  onConfigure,
  disabled,
  page,
  open,
  close
}) {
  const [query, setQuery] = useState('')
  if (page !== '对话模型')
    return (
      <button className="input-info" onClick={() => open('对话模型')}>
        <span>对话模型</span>
        <span>{current ? display(current) : '选择模型'}</span>
        <ChevronRight />
      </button>
    )
  const term = query.trim().toLowerCase()
  const list = options.filter((o) =>
    [o.group, o.label, o.display, ...(o.keywords ?? [])].join(' ').toLowerCase().includes(term)
  )
  async function select(option) {
    if (option.value === current?.value || (await change(option.value))) close()
  }
  function manage() {
    close()
    onConfigure()
  }
  return (
    <div className="mobile-model-list">
      {options.length > 10 && (
        <input
          type="search"
          placeholder="搜索模型"
          aria-label="搜索模型"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && list.length === 1 && !disabled && !list[0].disabled)
              void select(list[0])
            if (e.key === 'ArrowDown')
              e.currentTarget.parentElement.querySelector('button:not(:disabled)')?.focus()
          }}
        />
      )}
      {list.map((option, index) => (
        <div key={option.value}>
          {option.group && option.group !== list[index - 1]?.group && <h4>{option.group}</h4>}
          <button
            aria-pressed={option === current}
            disabled={disabled || option.disabled}
            onClick={() => select(option)}
          >
            {option.label}
            {option === current && <Check />}
          </button>
        </div>
      ))}
      {!list.length && <p>没有匹配的模型</p>}
      <ThinkingPicker thinking={thinking} />
      <button onClick={manage}>
        管理模型 <ChevronRight />
      </button>
    </div>
  )
}

/** @param {object} props 共用一层底部面板，系统返回先退出子页，附件和录音继续使用原草稿。 */
export function MobileInputTools({
  close,
  model,
  identity,
  diagnostics,
  files,
  disabled,
  record,
  replyVoice,
  toggleReplyVoice,
  enabled,
  onChange,
  active,
  problem
}) {
  const [page, open] = useState('')
  function back() {
    if (page) open('')
    else close()
  }
  const dialog = useModalDialog(back)
  function outside(e) {
    if (e.target === e.currentTarget && e.clientY < e.currentTarget.getBoundingClientRect().top)
      close()
  }
  return (
    <dialog
      {...dialog}
      className="mobile-input-sheet"
      data-back-view={page ? 'child' : 'sheet'}
      aria-label={page || '输入工具'}
      onClick={outside}
    >
      <header>
        {page && (
          <button onClick={back} aria-label="返回输入工具">
            <ChevronLeft />
          </button>
        )}
        <strong>{page || '输入工具'}</strong>
        <button aria-label="关闭输入工具" onClick={close}>
          <X />
        </button>
      </header>
      <div className="input-tool-body input-tool-root" hidden={!!page} inert={!!page}>
        <div className="input-quick">
          <AddAttachments
            draft={files}
            disabled={disabled}
            showLabel
            label="附件"
            onAdded={close}
          />
          <button onClick={record} disabled={disabled || !record}>
            <Mic />
            录音
          </button>
          <button onClick={() => open('工具')} disabled={disabled}>
            <SlidersHorizontal />
            工具
          </button>
          <button
            onClick={toggleReplyVoice}
            aria-pressed={replyVoice.enabled}
            aria-label="语音合成"
            disabled={Boolean(replyVoice.disabledReason)}
          >
            <AudioLines />
            回复语音
          </button>
        </div>
        {model({ page: '', open, close })}
        {identity}
        {diagnostics}
        {!disabled && <QuickTools enabled={enabled} onChange={onChange} />}
      </div>
      {page && (
        <div className="input-tool-body input-tool-child" key={page}>
          {page === '工具' ? (
            <ToolMenu inline enabled={enabled} onChange={onChange} active={active} />
          ) : (
            model({ page, open, close })
          )}
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
    </dialog>
  )
}
