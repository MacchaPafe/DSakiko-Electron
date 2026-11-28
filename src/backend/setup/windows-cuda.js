import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const cu128Capabilities = new Set([
  '5.0',
  '5.2',
  '5.3',
  '6.0',
  '6.1',
  '7.0',
  '7.5',
  '8.0',
  '8.6',
  '8.9',
  '9.0',
  '10.0',
  '12.0'
])

/** @param {string} result NVIDIA 工具返回的计算能力和驱动信息。 @returns {boolean} 首个 CUDA 设备满足已确认的 Windows 包要求。 */
export function supportsCu128(result) {
  const [capability, driver] = result
    .trim()
    .split(/\r?\n/, 1)[0]
    .split(',')
    .map((value) => value.trim())
  if (!cu128Capabilities.has(capability) || !/^\d+\.\d+$/.test(driver)) return false
  const [major, minor] = driver.split('.').map(Number)
  // 采用 CUDA 12.8 GA 对应的 Windows 驱动版本作为自动选包基线。
  return major > 570 || (major === 570 && minor >= 65)
}

/** @returns {Promise<boolean>} NVIDIA 驱动本机查询失败时保守使用 CPU。 */
export async function detectWindowsCuda() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return false
  const tools = [
    path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
    path.join(
      process.env.ProgramFiles ?? 'C:\\Program Files',
      'NVIDIA Corporation',
      'NVSMI',
      'nvidia-smi.exe'
    )
  ]
  for (const tool of tools) {
    try {
      const { stdout } = await run(
        tool,
        ['--query-gpu=compute_cap,driver_version', '--format=csv,noheader'],
        {
          windowsHide: true,
          timeout: 2000,
          maxBuffer: 4096
        }
      )
      return supportsCu128(stdout)
    } catch {
      // NVIDIA 驱动有两种常见安装布局，从固定系统位置查找。
    }
  }
  return false
}
