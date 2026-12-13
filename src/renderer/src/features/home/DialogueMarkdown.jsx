import { optionalPlatform } from '../../host/platform.js'
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  dialogueMarkdown,
  remarkDialogueLinks,
  webHref
} from '../../../../shared/dialogue-markdown.js'

const ChatFileContext = createContext(null)

function useWorkspaceNames(chat) {
  const files = chat?.meta.workspaceFiles
  return useMemo(() => files?.map((file) => file.name), [files])
}

function openLink(event) {
  const open = optionalPlatform()?.links.openExternal
  if (!open) return
  event.preventDefault()
  void open(event.currentTarget.href)
}

/** @param {{href?: string, children: import('react').ReactNode}} props 网页地址和可见内容。
 * @returns {import('react').ReactNode} 经校验后由系统浏览器打开的链接。
 */
export function WebLink({ href, children }) {
  const target = webHref(href)
  if (!target) return children
  return (
    <a href={target} target="_blank" rel="noreferrer" title={target} onClick={openLink}>
      {children}
    </a>
  )
}
function FileLink({ chatId, target, children }) {
  const host = optionalPlatform()?.files
  if (!chatId || !host?.dialogueFile) return children

  function reveal() {
    void host.dialogueFile({ chatId, target, action: 'reveal' })
  }

  function openMenu(event) {
    event.preventDefault()
    event.currentTarget.focus()
    const rect = event.currentTarget.getBoundingClientRect()
    const position =
      event.type === 'keydown'
        ? { x: Math.round(rect.left), y: Math.round(rect.bottom) }
        : undefined
    void host.dialogueFile({ chatId, target, action: 'menu', position })
  }

  function handleKeyDown(event) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event)
  }

  return (
    <button
      type="button"
      className="dialogue-file-link"
      title={target}
      aria-haspopup="menu"
      onClick={reveal}
      onContextMenu={openMenu}
      onKeyDown={handleKeyDown}
    >
      {children}
    </button>
  )
}

function MarkdownLink({ href, 'data-dialogue-file': target, children }) {
  const chatId = useContext(ChatFileContext)
  if (target)
    return (
      <FileLink chatId={chatId} target={target}>
        {children}
      </FileLink>
    )
  return <WebLink href={href}>{children}</WebLink>
}

const components = { a: MarkdownLink }

/** @typedef {{id: string, meta: {workspaceFiles?: {name: string}[]}}} DialogueFileScope 链接所属对话及已登记的工作区文件。 */

/** @param {{text: string, chat?: DialogueFileScope}} props 存档原文和文件所属对话。 @returns {import('react').ReactElement} 历史气泡正文。 */
export function MessageText({ text, chat }) {
  const workspaceNames = useWorkspaceNames(chat)
  return (
    <div className="message-text">
      <ChatFileContext.Provider value={chat?.id}>
        <Markdown
          remarkPlugins={[remarkGfm, [remarkDialogueLinks, { workspaceNames }]]}
          components={components}
          skipHtml
        >
          {text ?? ''}
        </Markdown>
      </ChatFileContext.Provider>
    </div>
  )
}

/** @param {{text: string, progress: import('./stage-controller.js').SubtitleProgress, chat?: DialogueFileScope}} props 当前台词、本地进度和文件所属对话。
 * @returns {import('react').ReactNode} 独立订阅逐字进度的字幕。
 */
export function PlayingSubtitle({ text, progress, chat }) {
  const revealed = useSyncExternalStore(progress.subscribe, progress.getSnapshot)
  return <SubtitleText text={text} revealed={revealed} chat={chat} />
}

/** @param {{text: string, revealed?: number, chat?: DialogueFileScope}} props 原文、文件所属对话与当前已朗读字数，译文不传进度。
 * @returns {import('react').ReactNode} 按朗读进度着色的字幕，链接保留键盘操作。
 */
export function SubtitleText({ text, revealed, chat }) {
  const workspaceNames = useWorkspaceNames(chat)
  const { segments } = useMemo(() => dialogueMarkdown(text, workspaceNames), [text, workspaceNames])
  let offset = 0
  const groups = []
  for (const run of segments) {
    let content = run.text
    if (run.audible && revealed !== undefined) {
      const start = offset
      const chars = Array.from(run.text)
      offset += chars.length
      content = chars.map((char, i) => (
        <span key={i} className={start + i < revealed ? 'spoken' : undefined}>
          {char}
        </span>
      ))
    }
    const previous = groups.at(-1)
    if (run.filePath && run.filePath === previous?.filePath) previous.parts.push(content)
    else groups.push({ filePath: run.filePath, href: run.href, parts: [content] })
  }
  return groups.map(({ filePath, href, parts }, index) => {
    if (filePath)
      return (
        <FileLink key={index} chatId={chat?.id} target={filePath}>
          {parts}
        </FileLink>
      )
    if (href)
      return (
        <WebLink key={index} href={href}>
          {parts}
        </WebLink>
      )
    return parts
  })
}
