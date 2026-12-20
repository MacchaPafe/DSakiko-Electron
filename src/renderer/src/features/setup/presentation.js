/**
 * @param {object} result 卸载后的文件回收结果。
 * @returns {string} 仅提示仍占用空间或回收中断的情况，已缺失的文件无需重试。
 */
export function removalNotice(result) {
  const notes = []
  if (result.aborted) notes.push('文件回收中断，可能仍有文件未删除。')
  else if (result.failed.length) notes.push(`有 ${result.failed.length} 个文件未能删除。`)
  const retained = result.skipped.filter((item) => item.reason === 'referenced').length
  if (retained) notes.push(`${retained} 个文件仍在使用，已保留。`)
  return notes.join('')
}

/** @param {number|null|undefined} bytes 后端字节数。 @param {number|null} fractionDigits 可选的固定小数位数，用于稳定总量显示。 @returns {string} 未知大小不显示为零。 */
export function formatBytes(bytes, fractionDigits = null) {
  if (bytes == null || !Number.isFinite(bytes)) return '大小待确认'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index =
    bytes === 0 ? 2 : Math.min(4, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1000))))
  const number = (bytes / 1000 ** index).toLocaleString('zh-CN', {
    minimumFractionDigits: fractionDigits ?? 0,
    maximumFractionDigits: fractionDigits ?? (index >= 3 ? 2 : 1)
  })
  return `${number} ${units[index]}`
}

/** @param {'cpu'|'cuda'|undefined} accelerator 运行包类型。 @param {boolean} [appleSilicon] 是否为苹果芯片通用运行包。 @returns {string|null} 可展示的运行环境名称。 */
export function acceleratorLabel(accelerator, appleSilicon = false) {
  if (accelerator === 'cuda') return 'NVIDIA GPU'
  if (accelerator === 'cpu') return appleSilicon ? 'CPU / Apple MPS' : 'CPU'
  return null
}

/** @param {number|null} seconds 后端估计，不能用动画计时伪造。 @returns {string|null} 可选的剩余时间说明。 */
export function remainingTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return null
  if (seconds < 60) return '预计不到 1 分钟'
  return `预计还需约 ${Math.ceil(seconds / 60)} 分钟`
}

const labels = {
  waiting: '等待下载',
  planned: '等待开始',
  running: '准备中',
  downloading: '下载中',
  installing: '安装与检查中',
  validating: '校验中',
  committing: '正在启用',
  ready: '已准备',
  paused: '已暂停',
  failed: '准备失败',
  cancelled: '已取消',
  interrupted: '等待继续',
  complete: '准备完成',
  succeeded: '准备完成'
}
/** @param {string} status 后端任务阶段。 @returns {string} 不暴露内部阶段代号的显示文案。 */
export function statusLabel(status) {
  return labels[status] ?? '准备中'
}

/** @param {import('./setup-flow.js').SetupSnapshot} job 任务。 @returns {Array<{id: string, name: string, status: string}>} 将运行环境与基础模型合并展示，只有全部组件就绪才算完成一项。 */
export function taskRows(job) {
  const groups = new Map()
  for (const component of job.download?.components ?? []) {
    const id = ['gsv.models', 'gsv.runtime'].includes(component.id) ? 'gsv' : component.id
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(component)
  }
  const names = {
    gsv: 'GPT-SoVITS',
    'gsv.v2ProPlus': 'V2 Pro / Pro Plus',
    'gsv.v4': 'V4',
    'gsv.v5turbo': 'V5 Turbo',
    'voice.sakiko': '祥子',
    'voice.anon': '爱音',
    'voice.soyo': '素世',
    'asr.runtime': '语音识别环境',
    'asr.models': '语音转文字'
  }
  return [...groups].map(([id, components]) => {
    let status = 'waiting'
    if (components.every((item) => item.status === 'ready')) status = 'ready'
    else {
      const active = components.find((item) => !['ready', 'waiting'].includes(item.status))
      if (active) status = active.status
    }
    const accelerator =
      id === 'gsv' ? acceleratorLabel(job.download?.accelerator, job.download?.appleSilicon) : null
    const name = names[id] ?? '资源组件'
    return { id, name: accelerator ? name + ' · ' + accelerator : name, status }
  })
}
