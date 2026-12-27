import { expect, test } from 'vitest'
import { describeDownload } from '../../src/renderer/src/features/home/download-presentation.js'

test('背景任务按实际下载镜像展示，恢复后可更换镜像，旧任务沿用 R2', () => {
  const job = { kind: 'background', status: 'paused', source: { name: '背景' } }
  expect(describeDownload(job)).toMatchObject({ sourceLabel: 'R2', resume: true, pause: false })
  const resumed = { ...job, status: 'running', source: { ...job.source, mirror: 'modelscope' } }
  expect(describeDownload(resumed)).toMatchObject({
    sourceLabel: 'ModelScope',
    pause: true,
    resume: false
  })
  expect(describeDownload({ ...resumed, status: 'failed' })).toMatchObject({
    resumeLabel: '重试',
    selectable: true
  })
})
test('安装期间不允许暂停，服装按文件数或百分比显示', () => {
  expect(
    describeDownload({ kind: 'download', status: 'running', phase: 'committing' })
  ).toMatchObject({ pause: false, installing: true })
  const job = { status: 'running', item: { version: 'v2' }, progress: { completed: 2, total: 5 } }
  expect(describeDownload(job)).toMatchObject({
    shortStatus: '正在下载 2/5',
    progress: { percent: 40 }
  })
  expect(describeDownload({ ...job, item: { version: 'v3' } }).shortStatus).toBe('正在下载 40%')
  expect(describeDownload({ ...job, status: 'installing' }).pause).toBe(false)
})

test('V5 下载失败时保留任务实际来源和切换镜像入口', () => {
  for (const [source, sourceLabel] of [
    ['gsv-turbo', 'ModelScope'],
    ['gsv-turbo-huggingface', 'Hugging Face']
  ]) {
    const job = { kind: 'download', status: 'failed', download: { source } }
    expect(describeDownload(job)).toMatchObject({ sourceLabel, selectable: true, resume: true })
  }
})

test('安装阶段使用实际读写和有界的时间估计，不显示虚构的百分比', () => {
  const job = {
    kind: 'download',
    status: 'running',
    phase: 'installing',
    download: {
      bytes: 100,
      totalBytes: 100,
      step: { label: '正在安装语音环境', start: 40, end: 70, since: 1000, duration: 30000 }
    }
  }
  const view = describeDownload(job, 31000)
  expect(view.status).toBe('正在准备语音功能')
  expect(view.progress.percent).toBeCloseTo(61.145, 1)
  expect(view.progress.description).toBe('')
  expect(describeDownload(job, 9999999).progress.percent).toBeLessThan(70)
  job.download.step = { label: '正在解压', start: 70, end: 80, completed: 50, total: 100 }
  expect(describeDownload(job).progress).toMatchObject({ percent: 75, description: '' })
})
