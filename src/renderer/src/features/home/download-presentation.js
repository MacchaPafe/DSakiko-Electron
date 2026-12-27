import { formatBytes, statusLabel } from '../setup/presentation.js'

const outfitStatus = {
  running: '正在下载',
  installing: '正在校验和安装',
  paused: '已暂停',
  interrupted: '等待继续',
  failed: '下载或安装失败',
  succeeded: '已安装'
}

function describeProgress(job, media) {
  if (media) {
    if (!job.progress?.total) return null
    const { completed, total } = job.progress
    const description =
      job.item?.version === 'v2'
        ? `${completed} / ${total} 个文件`
        : formatBytes(completed) + ' / ' + formatBytes(total)
    return { completed, total, description }
  }
  const { bytes, totalBytes } = job.download ?? {}
  if (!totalBytes) return null
  return {
    completed: bytes,
    total: totalBytes,
    description: formatBytes(bytes) + ' / ' + formatBytes(totalBytes)
  }
}

const downloadSources = {
  'gsv-huggingface': 'Hugging Face',
  'gsv-turbo': 'ModelScope',
  'gsv-turbo-huggingface': 'Hugging Face',
  'voices-r2': 'R2',
  voices: 'ModelScope',
  gsv: 'ModelScope',
  asr: 'ModelScope',
  runtimes: 'ModelScope',
  bestdori: 'Bestdori',
  modelscope: 'ModelScope',
  r2: 'R2'
}

/**
 * 只从任务快照推导状态，恢复下载时镜像可能已变更，不能用当前偏好替代本次任务来源。
 * @param {import('../../../../shared/contracts/download-jobs.js').DownloadJob} job 下载任务。
 * @returns {object} 供下载中心、背景与服装目录使用的进度、来源与操作。
 */
export function describeDownload(job, now = Date.now()) {
  const outfit = 'item' in job
  const background = job.kind === 'background'
  const media = outfit || background
  let source = job.download?.source
  if (outfit) source = job.item.mirror ?? job.item.source
  if (background) source = job.source.mirror ?? 'r2'
  const completed = job.status === 'succeeded'
  const installing =
    job.status === 'installing' ||
    (job.status === 'running' && ['validating', 'installing', 'committing'].includes(job.phase))
  const pause = (job.status === 'running' && !installing) || job.status === 'queued'
  const resume = ['paused', 'failed', 'interrupted'].includes(job.status)
  let status = media
    ? outfitStatus[job.status]
    : statusLabel(job.status === 'running' ? job.phase : job.status)
  let progress = completed || job.status === 'queued' ? null : describeProgress(job, media)
  if (progress)
    progress.percent = Math.min(100, Math.floor((progress.completed * 100) / progress.total))
  const step = job.status === 'running' && job.download?.step
  if (step) {
    const elapsed = Math.max(0, now - step.since)
    // Nuxt useLoadingIndicator 的反正切曲线只控制当前步骤的视觉位置。
    const ratio = step.duration
      ? (2 / Math.PI) * Math.atan((2 * elapsed) / step.duration)
      : Math.min(1, step.completed / Math.max(1, step.total))
    status = step.label
    if (installing) {
      const briefWrite =
        ['正在保存文件', '正在校验文件'].includes(step.label) &&
        elapsed < 1200 &&
        job.download.bytes < job.download.totalBytes
      if (briefWrite) status = '正在下载'
      else if (step.label.includes('语音环境')) status = '正在准备语音功能'
      else if (step.label.includes('检查')) status = '正在检查安装结果'
      else status = job.phase === 'committing' ? '即将完成' : '正在安装'
    }
    if (step.duration && elapsed > Math.max(60000, step.duration * 3))
      status += ' · 用时较长，可先聊天'
    progress = {
      percent: step.start + (step.end - step.start) * ratio,
      estimated: !!step.duration,
      description: installing ? '' : (progress?.description ?? '')
    }
    if (installing && status === '正在下载')
      progress.description = describeProgress(job, false)?.description ?? ''
  }
  let shortStatus = status
  if (pause && progress && !step)
    shortStatus =
      job.item?.version === 'v2'
        ? `正在下载 ${progress.completed}/${progress.total}`
        : `正在下载 ${progress.percent}%`
  return {
    completed,
    installing,
    status,
    shortStatus,
    progress,
    pause,
    resume,
    resumeLabel: job.status === 'failed' ? '重试' : '继续',
    selectable:
      background ||
      (outfit && job.item.version === 'v3') ||
      ['gsv', 'gsv-huggingface', 'gsv-turbo', 'gsv-turbo-huggingface'].includes(source),
    sourceLabel: downloadSources[source]
  }
}
