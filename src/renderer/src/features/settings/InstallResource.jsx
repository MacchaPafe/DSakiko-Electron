import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Progress } from '../../components/ui/progress.jsx'
import { isPendingDownload } from '../../../../shared/contracts/download-jobs.js'
import { useDownloadPresentation } from '../home/use-download-presentation.js'
import { formatBytes } from '../setup/presentation.js'
import { prepareInstall } from './use-voice-quote.js'

/** 设置与角色卡共享报价、确认、队列状态和重试操作。 */
export function InstallResource({
  client,
  setup,
  downloads,
  accelerator,
  target,
  label = '安装',
  formId,
  mode,
  onStarted,
  disabled,
  revision,
  estimate,
  catalogOption
}) {
  const [result, setResult] = useState(null)
  const [confirmed, setConfirmed] = useState(null)
  const [attempt, retry] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const ids = Array.isArray(target) ? target : [target]
  const jobs = downloads.resources.filter(isPendingDownload)
  const job = jobs.find((item) => ids.every((id) => item.download?.targets?.includes(id)))
  const state = useDownloadPresentation(job, !!downloads.error)
  const waiting = !!job
  const key = JSON.stringify({
    ids,
    accelerator,
    formId,
    mode,
    attempt,
    revision,
    queue: downloads.resources.map(({ id, status }) => [id, status])
  })
  useEffect(() => {
    if (waiting || estimate != null) return
    let current = true
    const { ids, accelerator, formId, mode } = JSON.parse(key)
    prepareInstall(client, ids, accelerator, formId, mode).then(
      (plan) => {
        if (current) setResult({ key, plan })
      },
      (problem) => {
        if (current) setResult({ key, problem: problem.message })
      }
    )
    return () => {
      current = false
    }
  }, [client, waiting, key, estimate, catalogOption])
  const current = result?.key === key ? result : null
  const plan = estimate != null ? { bytes: estimate, accelerator } : current?.plan
  async function start(choice) {
    setPending(true)
    setError('')
    try {
      if (job) await setup.controlDownload(job.id, state.pause ? 'pause' : 'resume')
      else {
        await setup.downloadManaged(target, choice.update, choice.accelerator)
        setConfirmed(null)
        onStarted?.()
      }
    } catch (problem) {
      setError(problem.message)
      retry((n) => n + 1)
    } finally {
      setPending(false)
    }
  }
  function request() {
    if (plan.replace) setConfirmed(plan)
    else void start(plan)
  }
  const blocked = disabled || pending || !!downloads.error
  if (job)
    return (
      <div className="resource-install">
        <span role="status">{downloads.error || state.status}</span>
        {(state.pause || state.resume) && (
          <Button size="sm" variant="outline" disabled={blocked} onClick={() => start()}>
            {state.pause ? '暂停' : state.resumeLabel}
          </Button>
        )}
        {state.progress && (
          <Progress
            className="resource-inline-progress"
            value={state.progress.percent}
            aria-label="安装进度"
            aria-valuetext={state.status}
          />
        )}
        {(error || job.problem) && <small role="alert">{error || job.problem?.message}</small>}
      </div>
    )
  if (estimate == null && current?.problem)
    return (
      <div className="resource-install">
        <small role="alert">{current.problem}</small>
        <Button size="sm" variant="outline" onClick={() => retry((n) => n + 1)}>
          重试
        </Button>
      </div>
    )
  if (plan && confirmed === plan)
    return (
      <div className="resource-install resource-conflict">
        <p>
          已修改过语音配置。
          {plan.unavailable ? '保留现有配置时无法完成安装。' : '要保留你的修改吗？'}
        </p>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirmed(null)}>
          取消
        </Button>
        <Button size="sm" variant="outline" disabled={blocked} onClick={() => start(plan.replace)}>
          覆盖修改 · {formatBytes(plan.replace.bytes)}
        </Button>
        {!plan.unavailable && (
          <Button size="sm" disabled={blocked} onClick={() => start(plan)}>
            保留修改 · {formatBytes(plan.bytes)}
          </Button>
        )}
      </div>
    )
  return (
    <div className="resource-install">
      {plan && plan.bytes > 0 && (
        <span title={plan.shared ? '含共享资源 ' + formatBytes(plan.shared) : undefined}>
          {formatBytes(plan.bytes)}
        </span>
      )}
      <Button size="sm" variant="outline" disabled={blocked || !plan} onClick={request}>
        <Download />
        {pending ? '正在提交…' : label}
      </Button>
      {(error || downloads.error) && <small role="alert">{error || downloads.error}</small>}
    </div>
  )
}
