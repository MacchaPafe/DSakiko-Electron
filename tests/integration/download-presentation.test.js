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
