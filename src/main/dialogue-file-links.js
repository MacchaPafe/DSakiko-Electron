import path from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { failure, requireValue, safeId } from '../backend/core/support.js'
import { isWithin } from '../backend/resources/files.js'

const launchable =
  /\.(?:action|app|appref-ms|bat|cmd|com|command|cpl|desktop|dll|dmg|exe|hta|inf|ins|iso|jar|js|jse|lnk|msc|msi|msp|pif|pkg|ps1|rdp|reg|scf|scpt|scr|sh|terminal|url|vb|vbe|vbs|webloc|workflow|wsf|wsh)$/i

/** @typedef {{chatId: string, target: string, action: 'reveal'|'menu', position?: {x: number, y: number}}} DialogueFileRequest 聊天中的用户点击和菜单请求。 */

function isLocalPath(target, canBeFileUrl = true) {
  if (typeof target !== 'string' || !target.trim() || target.length > 4096) return false
  if (/^[/\\]{2}/.test(target)) return false
  if (Array.from(target).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    return false
  }
  if (canBeFileUrl && /^file:\/\/\//i.test(target)) return true
  if (process.platform === 'win32') {
    if (/^[a-z]:[/\\]/i.test(target)) return !target.slice(2).includes(':')
    if (/^[/\\]/.test(target)) return false
  }
  return !target.includes(':')
}

function localPath(target) {
  requireValue(isLocalPath(target), 'invalid_dialogue_file', '文件路径无效。')
  if (!/^file:/i.test(target)) return target
  try {
    const url = new URL(target)
    if (url.hostname || url.search || url.hash) throw new Error()
    const filename = fileURLToPath(url)
    if (!isLocalPath(filename, false)) throw new Error()
    return filename
  } catch {
    throw failure('invalid_dialogue_file', '文件路径无效。')
  }
}

async function resolveFile(backend, chatId, target) {
  const filename = localPath(target)
  await backend.conversations.getSnapshot(safeId(chatId))
  const workspace = await backend.assets.workspaceDirectory(chatId)
  const absolute = path.isAbsolute(filename)
  const candidate = path.resolve(workspace, filename)
  if (!absolute) {
    requireValue(
      isWithin(workspace, candidate),
      'dialogue_file_outside_roots',
      '文件不在对话工作区中。'
    )
  }
  try {
    const actual = await realpath(candidate)
    if (!isWithin(workspace, actual)) {
      const { readableRoots } = (await backend.settings.get()).tools.files
      const roots = absolute
        ? await Promise.allSettled(readableRoots.map((root) => realpath(root)))
        : []
      requireValue(
        roots.some((root) => root.status === 'fulfilled' && isWithin(root.value, actual)),
        'dialogue_file_outside_roots',
        '文件不在对话工作区或已允许的目录中。'
      )
    }
    const metadata = await stat(actual)
    requireValue(metadata.isFile(), 'invalid_dialogue_file', '此链接未指向普通文件。')
    return { actual, opensAsProgram: launchable.test(actual) || !!(metadata.mode & 0o111) }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
      throw failure('dialogue_file_missing', '找不到文件，文件可能已被移动或删除。')
    }
    throw error
  }
}

/**
 * 从主进程校验用户选择的文件，调出系统菜单和文件操作。
 * @param {{backend: import('../backend/create-core-backend.js').CoreBackend, shell: typeof import('electron').shell, Menu: typeof import('electron').Menu, dialog: typeof import('electron').dialog, window: import('electron').BrowserWindow}} host 宿主服务。
 * @param {DialogueFileRequest} request 链接所属对话、路径及点击动作。
 * @returns {Promise<void>} 文件操作或菜单打开完成。
 */
export async function handleDialogueFile({ backend, shell, Menu, dialog, window }, request) {
  async function act(open) {
    try {
      const file = await resolveFile(backend, request.chatId, request.target)
      if (!open) {
        shell.showItemInFolder(file.actual)
        return
      }
      requireValue(!file.opensAsProgram, 'dialogue_file_program', '此文件可在文件管理器中查看。')
      const error = await shell.openPath(file.actual)
      requireValue(!error, 'dialogue_file_open_failed', '无法用默认应用打开此文件。')
    } catch (error) {
      if (!window.isDestroyed()) {
        await dialog.showMessageBox(window, {
          type: 'warning',
          message: error.problem?.message ?? '无法访问此文件。'
        })
      }
    }
  }
  if (request?.action === 'reveal') return act(false)
  requireValue(request?.action === 'menu', 'invalid_dialogue_file_action')
  const locationLabel =
    {
      darwin: '在 Finder 中显示',
      win32: '在资源管理器中显示'
    }[process.platform] ?? '在文件管理器中显示'
  const menu = Menu.buildFromTemplate([
    { label: '用默认应用打开', click: () => void act(true) },
    { label: locationLabel, click: () => void act(false) }
  ])
  const { x, y } = request.position ?? {}
  menu.popup({ window, ...(Number.isSafeInteger(x) && Number.isSafeInteger(y) ? { x, y } : {}) })
}
