import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

// Playwright 在 Windows 上给参数加引号，目录末尾的反斜杠会转义右引号。
export const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))
export const visibleWindows = process.env.DSAKIKO_E2E_VISIBLE === '1'
const quietLoader = fileURLToPath(new URL('./quiet-electron.cjs', import.meta.url))

/** @param {string[]} args 测试进程参数，包含独立的用户目录。 @returns {string[]} 主实例和唤起它的第二实例遵循同一窗口策略。 */
export function windowArgs(args) {
  return visibleWindows ? args : ['-r', quietLoader, ...args]
}

/**
 * 启动独立 Electron 实例，默认只让测试页面获得键盘焦点。
 * @param {Parameters<typeof _electron.launch>[0]} options Electron 启动参数。
 * @returns {ReturnType<typeof _electron.launch>} 已连接的 Electron 实例。
 */
export async function launchElectron(options) {
  const app = await _electron.launch({ timeout: 15000, ...options, args: windowArgs(options.args) })
  if (visibleWindows) return app
  const close = app.close.bind(app)
  const verify = () => app.evaluate(() => globalThis.checkQuietWindows())
  try {
    const page = await app.firstWindow({ timeout: 15000 })
    await verify()
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    app.close = async () => {
      try {
        await verify()
      } finally {
        await close()
      }
    }
    return app
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * @param {{server:{baseUrl:string,token:string},directory:string,home?:boolean,rendererUrl?:string}} options 测试后端与临时目录。
 * @returns {ReturnType<typeof launchElectron>} 用正式 preload 和测试后端启动页面。
 */
export function launchRenderer({ server, directory, home = false, rendererUrl }) {
  const connection = { baseUrl: server.baseUrl, token: server.token }
  const env = {
    ...process.env,
    DSAKIKO_E2E_RENDERER: JSON.stringify({ connection, rendererUrl, home })
  }
  delete env.ELECTRON_RUN_AS_NODE
  const args = [
    resolve(root, 'tests/e2e/renderer-host.cjs'),
    '--user-data-dir=' + resolve(directory, 'desktop')
  ]
  if (home) args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream')
  return launchElectron({ args, env })
}
