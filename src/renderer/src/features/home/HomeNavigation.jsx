import { useMobileLayout } from '../../mobile/layout.js'
import { optionalPlatform } from '../../host/platform.js'
import { useSyncExternalStore, useId, useLayoutEffect, useRef } from 'react'
import {
  Ellipsis,
  CloudCheck,
  CloudOff,
  CircleAlert,
  ChevronRight,
  CloudDownload,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { RolePortrait } from './RolePortrait.jsx'
import { CharacterAvatar } from './CharacterAvatar.jsx'
import { useRevealClock } from './use-reveal-clock.js'
import { characterChats } from './chat-commands.js'
import {
  characterSidebarGroupVars,
  resolveCharacterThemeColor
} from '../../styles/character-theme.js'
/** 侧边栏回复加载提示文案；仅用于首次生成活跃轮次，不含历史回放。 */
const SIDEBAR_REPLY_LABELS = {
  sending: '正在发送…',
  generation: '正在生成回复…',
  speech: '正在合成语音…',
  presentation: '正在播放回复…'
}

/** @param {object} props 对话、角色及菜单回调。 @returns {import('react').ReactElement} 侧栏中的一条对话。 */
export function ChatItem({
  chat,
  selected,
  flow,
  onDelete,
  onDownload,
  roles,
  client,
  liveReply,
  replyPhase = null,
  preferChinese = true
}) {
  const mobile = useMobileLayout()
  const menu = useRef(null)
  const menuId = useId()
  function hold(event) {
    if (!mobile) return
    event.preventDefault()
    menu.current?.showPopover()
  }
  function select(event) {
    if (menu.current?.matches(':popover-open')) {
      event.stopPropagation()
      return
    }
    if (chat.offlineMissing) return
    flow.selectChat(chat)
  }
  function remove() {
    onDelete(chat)
  }
  const now = useRevealClock(chat.lastReplyRevealAt ? [{ revealAt: chat.lastReplyRevealAt }] : [])
  const original = liveReply?.line.text ?? chat.lastReply
  const translation = liveReply ? liveReply.translation : chat.lastReplyTranslation
  let preview = (preferChinese && translation) || original
  if (!liveReply && chat.lastReplyRevealAt > now) preview = '正在抽签'
  if (chat.offlineMissing) preview = chat.title
  const theatre = chat.mode === 'scripted-dialogue'
  const actors = theatre
    ? (chat.characterIds ?? []).map(
        (id) =>
          roles?.find((item) => item.id === id) ?? {
            id,
            displayName: chat.characterNames?.[id] ?? id
          }
      )
    : []
  const replyLabel = replyPhase ? (SIDEBAR_REPLY_LABELS[replyPhase] ?? '正在回复…') : null
  const rowClass =
    'home-chat-row' + (theatre ? ' theatre-chat-row' : '') + (selected ? ' selected' : '')
  return (
    <div className={rowClass} data-replying={replyLabel ? 'true' : undefined}>
      <button
        onClick={select}
        onContextMenu={hold}
        data-offline-missing={chat.offlineMissing || undefined}
        aria-current={selected ? 'page' : undefined}
        aria-description={
          chat.offlineMissing ? '本机暂无记录，连接电脑后即可查看' : (replyLabel ?? undefined)
        }
        title={replyLabel ?? undefined}
      >
        {theatre ? (
          <>
            <span className="theatre-chat-avatars" aria-hidden="true">
              {actors.slice(0, 2).map((actor) => (
                <CharacterAvatar
                  key={actor.id}
                  role={actor}
                  client={client}
                  size={26}
                  className="theatre-chat-avatar"
                />
              ))}
            </span>
            <span className="theatre-chat-meta">
              <span className="theatre-chat-title-row">
                {replyLabel && <span className="home-reply-spinner" aria-hidden="true" />}
                <span className="theatre-chat-title">{chat.title}</span>
              </span>
              {!chat.offlineMissing && (
                <span className="theatre-chat-preview">{preview || '尚未生成剧本'}</span>
              )}
            </span>
          </>
        ) : (
          <span className="home-chat-content">
            {replyLabel && <span className="home-reply-spinner" aria-hidden="true" />}
            <span className="home-chat-preview">{preview || '暂无回复'}</span>
          </span>
        )}
        {chat.offlineMissing && (
          <CloudOff className="offline-missing" aria-hidden="true" size={17} />
        )}
      </button>
      {mobile ? (
        <>
          {onDownload && !chat.offlineMissing && (
            <ChatSaveBadge store={optionalPlatform().offline} chat={chat} open={onDownload} />
          )}
          <Button
            variant="ghost"
            className="chat-more"
            size="icon"
            aria-label={'更多：' + chat.title}
            popoverTarget={menuId}
          >
            <Ellipsis />
          </Button>
          <div ref={menu} id={menuId} popover="auto" className="mobile-chat-menu">
            {onDownload && (
              <button
                onClick={() => {
                  menu.current.hidePopover()
                  onDownload(chat)
                }}
              >
                <CloudDownload />
                离线保存
              </button>
            )}
            <button
              onClick={() => {
                menu.current.hidePopover()
                remove()
              }}
            >
              <Trash2 />
              删除对话
            </button>
          </div>
        </>
      ) : (
        <Button
          className="home-chat-delete"
          size="icon-sm"
          variant="ghost"
          onClick={remove}
          aria-label={'删除对话：' + chat.title}
        >
          <Trash2 size={14} />
        </Button>
      )}
    </div>
  )
}
function ChatSaveBadge({ chat, store, open }) {
  const saved = useSyncExternalStore(store.history.subscribe, () =>
    Boolean(store.history.current().pins?.[chat.id])
  )
  const task = useSyncExternalStore(store.subscribe, () => {
    const current = store.getSnapshot().download
    return current?.id === chat.id ? current : null
  })
  if (task && ['error', 'download', 'saving'].includes(task.phase)) {
    const error = task.phase === 'error'
    return (
      <button
        className="home-chat-download"
        aria-label={error ? '下载失败' : '查看下载进度'}
        onClick={() => open(chat)}
      >
        {error ? <CircleAlert size={18} /> : <CloudDownload size={18} />}
      </button>
    )
  }
  return saved ? <CloudCheck aria-label="已离线保存" size={16} /> : null
}
function CharacterGroup({
  role,
  activeFormId,
  renderPortrait,
  retryPortrait,
  state,
  activeChatPhases,
  flow,
  client,
  expanded,
  onToggle,
  onDelete,
  onDownload,
  onAffiliation
}) {
  const active = state.target.characterId === role.id
  const listId = useId()
  const unconfirmed = role.bangDreamId === undefined
  const roleName = role.name ?? role.displayName
  const subtitle =
    role.forms?.length > 1
      ? (role.forms.find((form) => form.id === activeFormId)?.displayName ?? role.displayName)
      : role.cardSubtitle
  const groupThemeColor = resolveCharacterThemeColor(role, role.defaultFormId)
  const groupThemeStyle = characterSidebarGroupVars(groupThemeColor, true)
  const chats = characterChats(state.chats, role.id)
  const activeChatPhase =
    chats.map((chat) => activeChatPhases[chat.id]).find(Boolean) ??
    ((state.pendingCharacterIds ?? []).includes(role.id) ? 'sending' : null)
  // 展开状态下由具体对话条目承接加载动画，折叠后改由角色卡给出轻量提示，避免上下重复转圈。
  const collapsedReplyLabel =
    !expanded && activeChatPhase ? (SIDEBAR_REPLY_LABELS[activeChatPhase] ?? '正在回复…') : null
  function toggle(event) {
    onToggle(role.id, event.currentTarget)
  }
  function create() {
    flow.newChat(role.id)
  }
  function affiliation() {
    onAffiliation(role)
  }
  return (
    <section
      className="home-role-group"
      style={groupThemeStyle}
      data-has-role-theme={groupThemeStyle ? 'true' : undefined}
    >
      <div className="home-role-header">
        <button
          className={'home-role' + (expanded ? ' selected' : '')}
          aria-current={active ? 'true' : undefined}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-description={collapsedReplyLabel ?? undefined}
          title={collapsedReplyLabel ?? undefined}
          data-replying={collapsedReplyLabel ? 'true' : undefined}
          onClick={toggle}
        >
          <RolePortrait
            role={role}
            client={client}
            renderPortrait={renderPortrait}
            retry={active && retryPortrait}
          />
          <ChevronRight className="home-role-chevron" size={14} aria-hidden="true" />
          <span className="home-role-name-wrap">
            <span className="home-role-label">
              <span className="home-role-name">{roleName}</span>
              {active && subtitle && subtitle !== roleName && (
                <small aria-hidden="true" title={subtitle}>
                  {subtitle}
                </small>
              )}
            </span>
            {collapsedReplyLabel && (
              <span className="home-reply-spinner home-role-reply-spinner" aria-hidden="true" />
            )}
          </span>
        </button>
        <Button
          className="home-role-affiliation"
          variant="ghost"
          size="icon-xs"
          data-unconfirmed={unconfirmed || undefined}
          aria-label={
            (unconfirmed ? '确认角色归属：' : '编辑角色：') + (role.name ?? role.displayName)
          }
          title={unconfirmed ? '确认角色归属' : '编辑角色'}
          onClick={affiliation}
        >
          {unconfirmed ? (
            <span className="home-role-unconfirmed-badge">待关联</span>
          ) : (
            <Pencil size={14} />
          )}
        </Button>
      </div>
      {/* 收起时保留列表布局供过渡使用，并立即移除内部控件的焦点与交互。 */}
      <div
        className="home-role-disclosure"
        data-expanded={expanded}
        id={listId}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div className="home-role-disclosure-clip">
          <div className="home-role-chats">
            <Button variant="ghost" className="home-new-chat" onClick={create}>
              <Plus size={14} />
              新对话
            </Button>
            {chats.map((chat) => (
              <ChatItem
                key={chat.id}
                chat={chat}
                replyPhase={activeChatPhases[chat.id] ?? null}
                preferChinese={state.settings?.display?.preferChinesePreview}
                selected={state.target.chatId === chat.id}
                flow={flow}
                onDelete={onDelete}
                onDownload={onDownload}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

/** @typedef {{button: HTMLButtonElement, list: HTMLElement, nav: HTMLElement, offset: number}} RoleScrollAnchor 切换到下方分组时，记录角色卡在滚动区域内的位置。 */
/** @param {RoleScrollAnchor} anchor 本次折叠的滚动锚点。 @returns {() => void} 中止滚动补偿并清理监听。 */
function keepRoleInView({ button, list, nav, offset }) {
  const controller = new AbortController()
  const firstAction = document
    .getElementById(button.getAttribute('aria-controls'))
    ?.querySelector('.home-new-chat')
  // 浏览器可能选中正在收起的旧内容作为锚点，这次过渡由新角色卡来决定滚动位置。
  const previousAnchor = nav.style.overflowAnchor
  nav.style.overflowAnchor = 'none'

  function adjustScroll() {
    const header = button.getBoundingClientRect()
    const roomForAction = firstAction
      ? firstAction.getBoundingClientRect().bottom - header.top
      : header.height
    const target = Math.max(0, Math.min(offset, nav.clientHeight - roomForAction))
    const position = header.top - nav.getBoundingClientRect().top
    nav.scrollTop += position - target
  }
  const observer = new ResizeObserver(adjustScroll)
  function stop() {
    if (controller.signal.aborted) return
    controller.abort()
    observer.disconnect()
    nav.style.overflowAnchor = previousAnchor
  }

  adjustScroll()
  const transition = list
    .getAnimations()
    .find((animation) => animation.transitionProperty === 'grid-template-rows')
  if (transition) {
    observer.observe(list)
    void transition.finished.then(() => {
      if (!controller.signal.aborted) adjustScroll()
      stop()
    }, stop)
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
      nav.addEventListener(event, stop, { passive: true, signal: controller.signal })
  } else stop()
  return stop
}

/** @param {object} props 角色列表和会话操作。 @returns {import('react').ReactElement[]} 可独立展开的角色分组。 */
export function CharacterGroups({
  state,
  activeChatPhases,
  activeFormId,
  renderPortrait,
  retryPortrait,
  flow,
  client,
  expandedRoleId,
  onExpandChange,
  onDelete,
  onDownload,
  onAffiliation
}) {
  const scrollAnchor = useRef(null)
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current
    scrollAnchor.current = null
    if (anchor) return keepRoleInView(anchor)
  }, [expandedRoleId])

  function toggleRole(roleId, button) {
    const nav = button.closest('.home-navigation')
    const list = nav?.querySelector('.home-role-disclosure[data-expanded="true"]')
    const closingAbove = list?.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    scrollAnchor.current = closingAbove
      ? {
          button,
          list,
          nav,
          offset: button.getBoundingClientRect().top - nav.getBoundingClientRect().top
        }
      : null
    onExpandChange((current) => {
      const resolved = current === undefined ? state.target.characterId : current
      return resolved === roleId ? null : roleId
    })
  }

  return state.characters.map((role) => (
    <CharacterGroup
      key={role.id}
      role={role}
      activeFormId={activeFormId}
      renderPortrait={renderPortrait}
      retryPortrait={retryPortrait}
      state={state}
      activeChatPhases={activeChatPhases}
      flow={flow}
      client={client}
      expanded={expandedRoleId === role.id}
      onToggle={toggleRole}
      onDelete={onDelete}
      onDownload={onDownload}
      onAffiliation={onAffiliation}
    />
  ))
}
