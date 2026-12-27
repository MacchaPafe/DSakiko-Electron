import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  AudioLines,
  Image as Picture,
  ChevronRight,
  Download,
  Shirt,
  X
} from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Progress } from '../../components/ui/progress.jsx'
import { useDownloadPresentation } from './use-download-presentation.js'
import { formatBytes, taskRows } from '../setup/presentation.js'
import { isPendingDownload } from '../../../../shared/contracts/download-jobs.js'
import './download-center.css'

const categories = [
  { id: 'all', label: '全部' },
  { id: 'outfits', label: 'Live2D 服装' },
  { id: 'backgrounds', label: '舞台背景' },
  { id: 'resources', label: '附加资源' }
]

function resourceDescription(job) {
  const targets = job.download?.targets ?? []
  const names = taskRows(job)
    .filter((row) => targets.includes(row.id))
    .map((row) => (row.id.startsWith('voice.') ? row.name + '语音包' : row.name))
  if (targets.includes('asr')) names.push('语音输入')
  if (names.length) return names.join('、')
  return (
    taskRows(job)
      .map((row) => (row.id.startsWith('voice.') ? row.name + '语音包' : row.name))
      .join('、') || '附加资源'
  )
}

function resourceTarget(job) {
  const components = job.download?.components ?? []
  return (
    components.find((item) => item.id.startsWith('voice.'))?.id ?? components[0]?.id.split('.')[0]
  )
}

function outfitTargetName(job, roles, definitions) {
  const role = roles.find((item) => item.id === job.target.characterId)
  const definition = definitions.get(job.target.characterId)
  const form = definition?.forms.find((item) => item.id === job.target.formId)

  const formName = form?.displayName ?? job.target.formId
  return [role?.name ?? role?.displayName ?? job.target.characterId, formName]
    .filter(Boolean)
    .join(' · ')
}

function DownloadRow({
  job,
  roles,
  definitions,
  pending,
  error,
  onControl,
  onDestination,
  offline,
  finishing,
  onMirrors
}) {
  const outfit = 'item' in job
  const background = job.kind === 'background'
  const media = outfit || background
  let Icon = AudioLines
  let title = media ? '' : resourceDescription(job)
  if (outfit) {
    Icon = Shirt
    title = job.item.name
  }
  if (background) {
    Icon = Picture
    title = job.source.name
  }
  const {
    completed,
    installing,
    status,
    progress,
    pause,
    resume,
    sourceLabel,
    selectable,
    resumeLabel
  } = useDownloadPresentation(job, offline)
  const problem = error ?? job.problem?.message

  let destinationLabel = '查看资源'
  if (outfit) destinationLabel = '查看已安装'
  if (background) destinationLabel = '查看背景'
  function control(event) {
    void onControl(job, event.currentTarget.value)
  }
  function destination() {
    onDestination(job)
  }
  return (
    <li className="download-center-row">
      <span className="download-center-icon">
        <Icon size={18} aria-hidden="true" />
      </span>
      <div className="download-center-item">
        <strong>{title}</strong>
        {outfit && <p>安装到 {outfitTargetName(job, roles, definitions)}</p>}
        <div className="download-center-progress-label">
          <span>
            {status}
            {!installing && sourceLabel && ` · ${sourceLabel}`}
          </span>
          {progress && <span>{progress.description}</span>}
        </div>
        {((completed && finishing) ||
          (!completed && job.status !== 'queued' && (progress || pause || installing))) && (
          <Progress
            value={completed ? 100 : (progress?.percent ?? null)}
            className="download-center-progress"
            aria-label={title + '下载进度'}
            aria-valuetext={progress?.description || status}
          />
        )}
        {problem && (
          <p className="outfit-error" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="download-center-actions">
        {!media && job.download?.cpuFallbackBytes != null && (
          <Button size="sm" variant="outline" disabled={pending} value="use-cpu" onClick={control}>
            改用 CPU · {formatBytes(job.download.cpuFallbackBytes)}
          </Button>
        )}
        {problem && selectable && onMirrors && (
          <Button size="sm" variant="ghost" onClick={onMirrors}>
            下载镜像
          </Button>
        )}
        {pause && (
          <Button size="sm" variant="outline" disabled={pending} value="pause" onClick={control}>
            暂停
          </Button>
        )}
        {resume && (
          <Button size="sm" variant="outline" disabled={pending} value="resume" onClick={control}>
            {resumeLabel}
          </Button>
        )}
        {(pause || resume) && (
          <Button size="sm" variant="ghost" disabled={pending} value="cancel" onClick={control}>
            取消
          </Button>
        )}
        {completed && (
          <Button size="sm" variant="ghost" onClick={destination}>
            {destinationLabel}
            <ChevronRight size={14} />
          </Button>
        )}
      </div>
    </li>
  )
}

/** @param {object} props 独立查询结果、任务操作和返回入口。 @returns {import('react').ReactElement} 共享浮窗中的下载任务视图。 */
export function DownloadCenter({
  client,
  setup,
  downloads,
  initial,
  returnTo,
  roles,
  onClose,
  onOutfit,
  onBackground,
  onResource,
  onMirrors
}) {
  const [category, setCategory] = useState(initial)
  const [operations, setOperations] = useState({})
  const [definitions, setDefinitions] = useState(() => new Map())
  const inFlight = useRef(new Set())
  const jobs =
    category === 'all'
      ? [...downloads.outfits, ...downloads.backgrounds, ...downloads.resources]
      : downloads[category]
  // 留出短暂的完成动画，避免进度条在安装即将结束时直接消失。
  const activeIds = JSON.stringify(jobs.filter(isPendingDownload).map((job) => job.id))
  const [previous, setPrevious] = useState(activeIds)
  useEffect(() => {
    const handle = setTimeout(() => setPrevious(activeIds), 450)
    return () => clearTimeout(handle)
  }, [activeIds])
  const prior = new Set(JSON.parse(previous))
  const finishing = (job) =>
    job.kind === 'download' && job.status === 'succeeded' && prior.has(job.id)
  const pending = jobs.filter((job) => isPendingDownload(job) || finishing(job))
  const recent = jobs
    .filter((job) => job.status === 'succeeded' && !finishing(job))
    .sort((a, b) => (b.completedAt ?? b.expiresAt ?? 0) - (a.completedAt ?? a.expiresAt ?? 0))
    .slice(0, 10)
  const targetIds = JSON.stringify(
    [
      ...new Set(
        [...pending, ...recent].filter((job) => 'item' in job).map((job) => job.target.characterId)
      )
    ].sort()
  )

  useEffect(() => {
    const ids = JSON.parse(targetIds)
    if (!ids.length) return
    let current = true
    void Promise.allSettled(ids.map((id) => client.characters.get(id))).then((results) => {
      if (!current) return
      setDefinitions(
        new Map(
          results.flatMap((result, index) =>
            result.status === 'fulfilled' ? [[ids[index], result.value]] : []
          )
        )
      )
    })
    return () => {
      current = false
    }
  }, [client, targetIds])

  async function control(job, action) {
    if (inFlight.current.has(job.id)) return
    inFlight.current.add(job.id)
    setOperations((previous) => ({ ...previous, [job.id]: { pending: true } }))
    try {
      if (job.kind === 'background') await client.backgrounds.control(job.id, action)
      else if ('item' in job) await client.outfits.control(job.id, action)
      else await setup.controlDownload(job.id, action)
      setOperations((previous) => ({ ...previous, [job.id]: null }))
    } catch (error) {
      setOperations((previous) => ({ ...previous, [job.id]: { error: error.message } }))
    } finally {
      inFlight.current.delete(job.id)
    }
  }
  function destination(job) {
    if (job.kind === 'background') onBackground()
    else if ('item' in job) onOutfit(job.target)
    else onResource(resourceTarget(job))
  }
  function changeCategory(event) {
    setCategory(event.currentTarget.value)
  }
  function renderJob(job) {
    return (
      <DownloadRow
        offline={!!downloads.error}
        finishing={finishing(job)}
        key={job.id}
        job={job}
        roles={roles}
        definitions={definitions}
        pending={operations[job.id]?.pending}
        error={operations[job.id]?.error}
        onControl={control}
        onDestination={destination}
        onMirrors={onMirrors}
      />
    )
  }

  return (
    <div className="download-center-layout">
      <header className="download-center-header">
        <h2 tabIndex={-1} data-dialog-focus>
          下载中心
        </h2>
        {returnTo ? (
          <Button variant="ghost" size="sm" onClick={onClose}>
            <ArrowLeft size={16} />
            返回{returnTo}
          </Button>
        ) : (
          <Button variant="ghost" size="icon" aria-label="关闭下载中心" onClick={onClose}>
            <X size={20} />
          </Button>
        )}
      </header>
      <div className="download-center-filters" role="group" aria-label="任务类别">
        {categories.map(({ id, label }) => (
          <Button
            key={id}
            size="sm"
            variant="ghost"
            value={id}
            aria-pressed={category === id}
            onClick={changeCategory}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="download-center-content">
        {downloads.loading && (
          <p className="download-center-empty" role="status">
            正在读取下载任务…
          </p>
        )}
        {downloads.error && (
          <div className="download-center-query-error" role="status">
            <span>部分下载任务暂时无法读取。</span>
            <Button size="sm" variant="outline" onClick={downloads.refresh}>
              重试
            </Button>
          </div>
        )}
        {!downloads.loading && !pending.length && (
          <div className="download-center-empty">
            <Download size={24} aria-hidden="true" />
            <p>{downloads.error ? '暂无可显示的任务' : '没有待处理的下载'}</p>
          </div>
        )}
        {pending.length > 0 && <ul className="download-center-list">{pending.map(renderJob)}</ul>}
        {recent.length > 0 && (
          <details className="download-center-recent">
            <summary>
              最近完成 <span>{recent.length}</span>
            </summary>
            <ul className="download-center-list">{recent.map(renderJob)}</ul>
          </details>
        )}
      </div>
    </div>
  )
}
