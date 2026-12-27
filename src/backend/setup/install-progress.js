// 文件传输、校验和落盘交替进行，给每个文件保留同一段连续区间。
// 安装耗时与压缩包大小无直接关系，单独留出环境和登记区间。
function weight(part) {
  const size = part.files.reduce((sum, f) => sum + f.sizeBytes, 0)
  return (
    size + (part.kind === 'runtime' ? Math.max(size, 500_000_000) : Math.max(size * 0.02, 100_000))
  )
}

/** @param {object} job 持久任务。@param {object} part 当前组件。@param {Function} notify 节流的快照发布入口。@returns {object} 当前组件的各阶段进度。 */
export function installProgress(job, part, notify) {
  const total = job.selected.reduce((s, p) => s + weight(p), 0)
  const scale = 99 / total
  const start =
    job.selected.slice(0, job.selected.indexOf(part)).reduce((s, p) => s + weight(p), 0) * scale
  const end = start + weight(part) * scale
  let offset = start
  let span = 0
  function step(label, left, right, count, duration) {
    job.step = {
      label,
      start: left,
      end: right,
      since: Date.now(),
      duration,
      completed: 0,
      total: count
    }
    notify()
  }
  function update(completed) {
    job.step.completed = completed
    notify()
  }
  return {
    file(file) {
      span = file.sizeBytes * scale
      step('正在下载', offset, offset + span * 0.78, file.sizeBytes)
    },
    update,
    verify(bytes, total) {
      if (job.phase !== 'validating') {
        job.phase = 'validating'
        step('正在校验文件', offset + span * 0.78, offset + span * 0.85, total)
      }
      update(bytes)
    },
    write(file) {
      step(
        file.archive ? '正在解压资源' : '正在保存文件',
        offset + span * 0.85,
        offset + span,
        file.expandedBytes ?? file.sizeBytes
      )
      offset += span
    },
    runtime(label, from, to, duration) {
      step(label, offset + (end - offset) * from, offset + (end - offset) * to, 0, duration)
    },
    register(count) {
      step(part.kind === 'voice' ? '正在导入语音' : '正在登记模型', offset, end, count)
    }
  }
}
