import { withTemporaryDraft } from '@/backend/temporary-draft.js'
import { archiveGroups } from './archive-filter.js'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Download,
  Info,
  ListFilter,
  Search
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Checkbox } from '../../components/ui/checkbox.jsx'
import { Tab, TabList, TabPanel, Tabs } from '../../components/ui/segmented-tabs.jsx'
import { assetTransfer } from '../../host/asset-transfer.js'

/**
 * @typedef {{tone: 'info'|'success'|'warning'|'error', text: string, warnings?: string[]}} ArchiveStatus
 */

function describeChat(chat, roleNames) {
  const names = (chat.characterIds ?? []).map((id) => roleNames.get(id) ?? id).filter(Boolean)
  if (chat.mode === 'scripted-dialogue') {
    if (chat.participantIssue) return '小剧场 · 角色缺失'
    return names.length ? '小剧场 · ' + names.join('、') : '小剧场'
  }
  if (chat.participantIssue) return '角色缺失'
  return names.join('、')
}

/**
 * 导出列表中的单条对话选项行，通过 `aria-labelledby` 固定复选框名称为对话标题。
 * @param {{chat: object, checked: boolean, current: boolean, meta: string, busy: boolean, idPrefix: string, onToggle: (chatId: string, checked: boolean) => void}} props 行属性与切换回调。
 * @returns {import('react').ReactElement} 可点击整行切换的对话选项。
 */
function ChatArchiveRow({ chat, checked, current, meta, busy, idPrefix, onToggle }) {
  const titleId = `${idPrefix}-title-${chat.id}`
  const metaId = `${idPrefix}-meta-${chat.id}`

  function handleCheckedChange(next) {
    onToggle(chat.id, Boolean(next))
  }

  return (
    <label
      data-current={current || undefined}
      className="chat-archive-row"
      data-selected={checked ? 'true' : undefined}
    >
      <Checkbox
        checked={checked}
        aria-labelledby={titleId}
        aria-describedby={meta ? metaId : undefined}
        disabled={busy}
        onCheckedChange={handleCheckedChange}
      />
      <div className="chat-archive-row-body">
        <div className="chat-archive-row-heading">
          <span id={titleId} className="chat-archive-row-title">
            {chat.title}
          </span>
          {current && <span className="chat-archive-badge">当前对话</span>}
        </div>
        {meta && (
          <span id={metaId} className="chat-archive-row-meta">
            {meta}
          </span>
        )}
      </div>
    </label>
  )
}

/**
 * 归档操作结果与告警提示条。
 * @param {{status: ArchiveStatus|null}} props 当前状态信息。
 * @returns {import('react').ReactElement|null} 分级状态提示。
 */
function ArchiveStatusBanner({ status }) {
  if (!status) return null
  const isError = status.tone === 'error'
  let Icon = Info
  if (status.tone === 'success') Icon = CheckCircle2
  else if (status.tone === 'warning') Icon = AlertTriangle
  else if (isError) Icon = AlertCircle

  return (
    <div
      className={`chat-archive-status chat-archive-status-${status.tone}`}
      role={isError ? 'alert' : 'status'}
    >
      <Icon className="chat-archive-status-icon" size={15} aria-hidden="true" />
      <div className="chat-archive-status-body">
        <p>{status.text}</p>
        {status.warnings?.length > 0 && (
          <ul className="chat-archive-warnings">
            {status.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * 设置页中的对话导入与导出工作区，采用分段页签区分导出与导入流程。
 * @param {{client: object, flow: object, chats: object[], characters?: object[], currentId?: string|null}} props 会话目录、角色目录与共享客户端。
 * @returns {import('react').ReactElement} 跨端归档视图。
 */
export function ChatArchive({ client, flow, chats, characters = [], currentId }) {
  const idPrefix = useId()
  const [tab, setTab] = useState('export')
  const [ids, setIds] = useState(
    () => new Set(currentId && chats.some((chat) => chat.id === currentId) ? [currentId] : [])
  )
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState('all')
  const [roles, setRoles] = useState(new Set())
  const [roleQuery, setRoleQuery] = useState('')
  const list = useRef(null)
  const [audio, setAudio] = useState(true)
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)

  const roleNames = new Map(
    (characters ?? []).map((role) => [role.id, role.name ?? role.displayName ?? role.id])
  )
  const validChatIds = new Set(chats.map((chat) => chat.id))
  const selectedIds = [...ids].filter((id) => validChatIds.has(id))
  const selectedSet = new Set(selectedIds)

  const normalizedQuery = query.trim().toLowerCase()
  const groups = archiveGroups(chats, roleNames, { mode, roles, query: normalizedQuery })
  const filtered = [...groups.values()].flat()
  const participants = new Set(chats.flatMap((chat) => chat.characterIds ?? []))
  const choices = [...participants].map((id) => ({ id, name: roleNames.get(id) ?? '角色缺失' }))
  const matches = choices.filter(({ name, id }) =>
    [name, id].some((text) => text.toLowerCase().includes(roleQuery.toLowerCase().trim()))
  )
  const filteredView = Boolean(normalizedQuery || roles.size || mode !== 'all')
  const hasCurrent = validChatIds.has(currentId)
  useLayoutEffect(() => {
    const root = list.current
    if (!root || !hasCurrent || tab !== 'export') return
    // 仅首次进入及切换对话时定位，不因勾选或刷新目录改变阅读位置。
    const row = root.querySelector('[data-current]')
    if (row)
      root.scrollTop +=
        row.getBoundingClientRect().top -
        root.getBoundingClientRect().top -
        (root.clientHeight - row.offsetHeight) / 2
  }, [tab, currentId, hasCurrent])
  function toggleRole(id, checked) {
    const next = new Set(roles)
    if (checked) next.add(id)
    else next.delete(id)
    setRoles(next)
  }
  function roleOption({ id, name }) {
    return (
      <label key={id}>
        <Checkbox
          checked={roles.has(id)}
          disabled={busy}
          onCheckedChange={(checked) => toggleRole(id, checked)}
        />
        {name}
      </label>
    )
  }
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((chat) => selectedSet.has(chat.id))

  async function perform(operation) {
    setBusy(true)
    setStatus(null)
    try {
      await operation()
    } catch (error) {
      setStatus({ tone: 'error', text: error.message })
    } finally {
      setBusy(false)
    }
  }

  function handleTabChange(nextTab) {
    if (busy) return
    setTab(nextTab)
    setStatus(null)
  }

  function handleQueryChange(event) {
    setQuery(event.target.value)
  }

  function toggleChat(chatId, checked) {
    setIds((previous) => {
      const next = new Set(previous)
      if (checked) next.add(chatId)
      else next.delete(chatId)
      return next
    })
  }

  function selectAllFiltered() {
    setIds((previous) => {
      const next = new Set(previous)
      for (const chat of filtered) next.add(chat.id)
      return next
    })
  }

  function clearSelection() {
    setIds(new Set())
  }

  function handleAudioChange(next) {
    setAudio(Boolean(next))
  }

  function importFile() {
    void perform(async () => {
      const result = await withTemporaryDraft(client, async (draftId) => {
        const [file] = await assetTransfer(client).importFiles({
          purpose: 'archive',
          draftId,
          single: true,
          extensions: ['zip']
        })
        if (!file) return
        setStatus({ tone: 'info', text: '正在导入对话…' })
        return client.conversations.importChats(file.asset)
      })
      if (!result) return
      const warnings = result.warnings.map((item) => item.message)
      // 业务已提交，即使目录或自动选择失败也不能显示成导入失败。
      try {
        await flow.refreshChats()
        const selected = flow.getSnapshot().chats.find((chat) => chat.id === result.chatIds[0])
        if (result.chatIds.length === 1 && selected) flow.selectChat(selected)
      } catch {
        warnings.push('列表刷新失败，请重新打开对话列表，无需再次导入。')
      }
      setStatus({
        tone: warnings.length ? 'warning' : 'success',
        text: '已导入 ' + result.chatIds.length + ' 个对话。',
        ...(warnings.length ? { warnings } : {})
      })
    })
  }

  function exportFile() {
    void perform(async () => {
      setStatus({ tone: 'info', text: '正在打包对话…' })
      const archive = await client.conversations.exportChats(selectedIds, { includeAudio: audio })
      const saved = await assetTransfer(client).saveChatArchive(archive)
      setStatus(
        saved ? { tone: 'success', text: '已导出 ' + selectedIds.length + ' 个对话。' } : null
      )
    })
  }

  const audioLabelId = `${idPrefix}-audio-label`
  const audioHintId = `${idPrefix}-audio-hint`
  const hiddenCount =
    selectedIds.length - filtered.filter((chat) => selectedSet.has(chat.id)).length
  const selectionSummary = filteredView
    ? `匹配 ${filtered.length} 个 · 已选 ${selectedIds.length} 个` +
      (hiddenCount ? `（筛选外 ${hiddenCount}）` : '')
    : `已选 ${selectedIds.length} / 共 ${chats.length} 个对话`

  let listContent
  if (chats.length === 0) {
    listContent = <p className="chat-archive-empty">暂无可导出的对话。</p>
  } else if (filtered.length === 0) {
    listContent = <p className="chat-archive-empty">没有匹配的对话。</p>
  } else {
    listContent = [...groups].map(([id, rows]) => (
      <section key={id ?? 'theatre-group'} className="archive-group">
        <h4>
          {id === null ? '小剧场' : (roleNames.get(id) ?? '角色缺失')} <span>{rows.length}</span>
        </h4>
        {rows.map((chat) => (
          <ChatArchiveRow
            key={chat.id}
            chat={chat}
            checked={selectedSet.has(chat.id)}
            current={chat.id === currentId}
            meta={id === null || chat.participantIssue ? describeChat(chat, roleNames) : ''}
            busy={busy}
            idPrefix={idPrefix}
            onToggle={toggleChat}
          />
        ))}
      </section>
    ))
  }

  return (
    <div className="chat-archive" data-dialog-busy={busy || undefined}>
      <Tabs className="chat-archive-tabs-root" value={tab} onValueChange={handleTabChange}>
        <TabList className="chat-archive-tabs" aria-label="对话归档操作">
          <Tab value="export" disabled={busy}>
            导出对话
          </Tab>
          <Tab value="import" disabled={busy}>
            导入对话
          </Tab>
        </TabList>

        <TabPanel className="chat-archive-panel" value="export">
          <div className="archive-filter-bar">
            <Tabs value={mode} onValueChange={setMode}>
              <TabList aria-label="对话类型筛选">
                <Tab disabled={busy} value="all">
                  全部
                </Tab>
                <Tab disabled={busy} value="chat">
                  对话
                </Tab>
                <Tab disabled={busy} value="theatre">
                  小剧场
                </Tab>
              </TabList>
            </Tabs>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy || !choices.length}
              popoverTarget={idPrefix + '-filter'}
            >
              <ListFilter size={15} />
              角色{roles.size ? ' (' + roles.size + ')' : ''}
            </Button>
            <div
              popover="auto"
              className="archive-role-filter"
              id={idPrefix + '-filter'}
              aria-label="按角色筛选"
            >
              <header>
                <strong>包含任一角色</strong>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setRoles(new Set())}
                >
                  清除筛选
                </Button>
              </header>
              {choices.length > 10 && (
                <input
                  type="search"
                  className="field-input"
                  aria-label="搜索角色"
                  placeholder="搜索角色…"
                  value={roleQuery}
                  onChange={(event) => setRoleQuery(event.target.value)}
                />
              )}
              <div>
                {matches.map(roleOption)}
                {!matches.length && <p>没有匹配的角色</p>}
              </div>
              <Button type="button" popoverTarget={idPrefix + '-filter'} popoverTargetAction="hide">
                完成
              </Button>
            </div>
          </div>
          <div className="chat-archive-search">
            <Search className="chat-archive-search-icon" size={15} aria-hidden="true" />
            <input
              type="search"
              className="field-input"
              aria-label="搜索对话"
              placeholder="按标题或角色搜索对话…"
              value={query}
              disabled={busy}
              onChange={handleQueryChange}
            />
          </div>

          <div className="chat-archive-selection-bar">
            <span>{selectionSummary}</span>
            <div className="chat-archive-selection-actions">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy || filtered.length === 0 || allFilteredSelected}
                onClick={selectAllFiltered}
              >
                全选
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy || selectedIds.length === 0}
                onClick={clearSelection}
              >
                清空选择
              </Button>
            </div>
          </div>

          <div ref={list} className="chat-archive-list">
            {listContent}
          </div>

          <div className="chat-archive-export-footer">
            <label className="chat-archive-option">
              <Checkbox
                checked={audio}
                aria-labelledby={audioLabelId}
                aria-describedby={audioHintId}
                disabled={busy}
                onCheckedChange={handleAudioChange}
              />
              <span className="chat-archive-option-text">
                <span id={audioLabelId} className="chat-archive-option-title">
                  包含历史语音
                </span>
                <span id={audioHintId} className="chat-archive-option-hint">
                  打包已合成的语音文件，归档体积会明显增大
                </span>
              </span>
            </label>
            <Button type="button" disabled={busy || !selectedIds.length} onClick={exportFile}>
              <Download size={15} aria-hidden="true" />
              导出所选 {selectedIds.length} 个对话…
            </Button>
          </div>
        </TabPanel>

        <TabPanel className="chat-archive-panel" value="import">
          <article className="settings-card chat-archive-import-card">
            <div className="chat-archive-import-icon" aria-hidden="true">
              <ArchiveRestore size={20} />
            </div>
            <div className="chat-archive-import-copy">
              <h4>从归档文件导入对话</h4>
              <p>选择之前导出的 .zip 对话归档。</p>
            </div>
            <Button type="button" disabled={busy} onClick={importFile}>
              导入对话…
            </Button>
          </article>
        </TabPanel>
      </Tabs>

      <ArchiveStatusBanner status={status} />
    </div>
  )
}
