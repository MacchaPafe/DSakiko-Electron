import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { requireValue } from '../core/support.js'

export const architectureOptions = [
  { id: 'gsv.v2ProPlus', name: 'V2 Pro / Pro Plus' },
  { id: 'gsv.v4', name: 'V4' },
  { id: 'gsv.v5turbo', name: 'V5 Turbo' }
]

export const turboFiles = [
  {
    path: 'gsv-v5-pretrained/s2Gv5turbo.pth',
    sizeBytes: 766406144,
    sha256: '287b32a06b7d486f5303ec520468b0728fb01aac8b0f5d86fd5455c9a1d3e022'
  },
  {
    path: 'gsv-v5-pretrained/vocoder.pth',
    sizeBytes: 57761163,
    sha256: 'b7543c83222aa2105bb4efb56845086bc5f2eeba61243d723ffa062052b3221f'
  }
].map((file) => ({ ...file, source: 'gsv-turbo' }))

/** @param {string} name 旧清单或已导入的相对路径。 @returns {string} 独立可维护的安装单元。 */
export function gsvComponentId(name) {
  if (/(^|\/)gsv-v4-pretrained\//.test(name)) return 'gsv.v4'
  if (/(^|\/)gsv-v5-pretrained\//.test(name)) return 'gsv.v5turbo'
  if (/(^|\/)(sv|v2Pro)\//.test(name)) return 'gsv.v2ProPlus'
  return 'gsv.models'
}

/** @param {object[]} files 兼容旧版的全量清单。 @param {string} version 发布版本。 @returns {object[]} 运行环境和公共前端由各架构共享。 */
export function gsvComponents(files, version) {
  const components = []
  for (const id of ['gsv.models', ...architectureOptions.map((item) => item.id)]) {
    let selected = files.filter((file) => gsvComponentId(file.path) === id)
    // 独立于旧版下载清单，正式镜像具备两份固定权重后可直接接管。
    const fallback =
      id === 'gsv.v5turbo' &&
      !turboFiles.every((expected) =>
        selected.some(
          (file) =>
            file.path.endsWith(expected.path) &&
            file.sizeBytes === expected.sizeBytes &&
            file.sha256 === expected.sha256
        )
      )
    if (fallback) selected = turboFiles
    components.push({
      id,
      kind: 'gsv',
      version: fallback ? 'v5turbo' : version,
      available: id === 'gsv.models' || selected.length > 0,
      requires: id === 'gsv.models' ? [] : ['gsv.models', 'gsv.runtime'],
      files: selected
    })
  }
  return components
}

/** @param {object} release 发布清单中的角色。 @returns {string} 旧角色包默认使用 Pro Plus。 */
export function voiceArchitecture(release) {
  const ids = (release?.requires ?? []).filter(
    (id) => !['gsv.runtime', 'gsv.shared', 'gsv.models'].includes(id)
  )
  if (!ids.length) return 'gsv.v2ProPlus'
  requireValue(
    ids.length === 1 && architectureOptions.some((item) => item.id === ids[0]),
    'resource_app_upgrade_required',
    '角色语音需要较新的语音架构。'
  )
  return ids[0]
}

// 与 Python 加载器使用相同的旧版权重标识，仅用于识别架构。下载完整性另外校验 SHA-256。
const headers = {
  '04': 'v4',
  '05': 'v2Pro',
  '06': 'v2ProPlus',
  '08': 'v5turbo',
  '00': 'v1',
  '01': 'v2'
}
const prefixes = {
  '4f26b9476d0c5033e04162c486074374': 'v4',
  '6bc5cb2a195cc8ec22b2e723cd4d6f47': 'v5turbo',
  c7e9fce2223f3db685cdfa1e6368728a: 'v2Pro',
  '66b313e39455b57ab1b0bc0b239c9d0a': 'v2ProPlus'
}

/** @param {string} file 本地 SoVITS 权重。 @returns {Promise<{architecture:string,lora:boolean}|null>} 只读文件头，不执行检查点内代码。 */
export async function inspectSovits(file) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const head = buffer.toString('latin1', 0, 2)
    let architecture = headers[head]
    if (!architecture && head === 'PK') {
      architecture = prefixes[createHash('md5').update(buffer.subarray(0, bytesRead)).digest('hex')]
      if (!architecture && buffer.includes('v5turbo')) architecture = 'v5turbo'
      if (!architecture && (await handle.stat()).size < 700 * 1024 * 1024) architecture = 'v2'
    }
    return architecture ? { architecture, lora: ['04', '08'].includes(head) } : null
  } finally {
    await handle.close()
  }
}

/**
 * 旧整包的引用仍由原安装记录持有。目录和下载估算只在内存中拆分，不重写旧版数据库。
 * @param {object} installed 安装记录。 @param {object[]} components 当前目录。
 * @param {Function} contentId 包内容指纹。 @returns {object} 可逐架构判断完整度的视图。
 */
export function installationView(installed, components, contentId) {
  const original = installed['gsv.models']
  if (!original?.refs) return installed
  const files = Object.entries(original.refs)
  const oldComponents = components.filter((item) => item.kind === 'gsv')
  const result = { ...installed }
  const combined = contentId({
    files: oldComponents.filter((item) => item.id !== 'gsv.v5turbo').flatMap((item) => item.files)
  })
  const shared = oldComponents.find((item) => item.id === 'gsv.models')
  for (const item of oldComponents) {
    if (item.id !== 'gsv.models' && installed[item.id]) continue
    const refs = Object.fromEntries(files.filter(([name]) => gsvComponentId(name) === item.id))
    const record = { ...original, id: item.id, refs }
    if (item.id !== 'gsv.models') {
      const names = Object.keys(refs)
      if (!names.length) continue
      const complete = item.files.every((file) =>
        names.some((name) => name === file.path || name.endsWith('/' + file.path))
      )
      if (!complete || record.version === 'legacy') record.status = 'partial'
    }
    if (record.contentId === combined || (shared && record.contentId === contentId(shared)))
      record.contentId = contentId(item)
    result[item.id] = record
  }
  return result
}
