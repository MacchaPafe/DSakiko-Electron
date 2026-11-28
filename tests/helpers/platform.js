import { symlink } from 'node:fs/promises'

/**
 * 用普通权限可创建的 Windows 联接点覆盖目录链接行为。
 * @param {string} target 已存在目录的绝对路径。
 * @param {string} link 链接路径。
 * @returns {Promise<void>}
 */
export function directoryLink(target, link) {
  return symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

/**
 * 文件级符号链接依赖 Windows 开发人员模式或进程权限。
 * @param {string} target 文件路径。
 * @param {string} link 链接路径。
 * @returns {Promise<boolean>} 当前进程是否成功创建文件链接。
 */
export async function tryFileLink(target, link) {
  try {
    await symlink(target, link, 'file')
    return true
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return false
    throw error
  }
}

export const testPython =
  process.env.DSAKIKO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
