import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

// Playwright 在 Windows 上给参数加引号，目录末尾的反斜杠会转义右引号。
export const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))

/**
 * 为启动单独设置时限，让 Playwright 在初始化失败时清理子进程。
 * @param {Parameters<typeof _electron.launch>[0]} options Electron 启动参数。
 * @returns {ReturnType<typeof _electron.launch>} 已连接的 Electron 实例。
 */
export function launchElectron(options) {
  return _electron.launch({ timeout: 15000, ...options })
}
