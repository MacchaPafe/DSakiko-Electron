import { useSaveAction } from '../../components/ui/use-save-action.js'
import { Checkbox } from '../../components/ui/checkbox.jsx'
import { useCallback, useEffect, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Bug, Copy, Download, Trash2, X } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import { DIAGNOSTIC_EVENT_LABELS } from '../../../../shared/contracts/diagnostics.js'
import { platformHost } from '../../host/platform.js'
import {
  formatCacheRate,
  formatRunIssues,
  formatStepIssue,
  preferredDiagnosticStep,
  summarizeSafetyUsage
} from './format-usage.js'
import './diagnostics.css'

const prefixSections = { system: '系统消息', tools: '工具声明', messages: '消息块' }

function AdjacentComparison({ attempt, runId }) {
  const data = attempt?.comparison
  if (!data) return <p>此步骤没有可比较的出站请求。请在发送前开启本会话的完整快照采集。</p>
  const ref = data.previous
  const { common, previousCount, currentCount, changedFields, cacheReadDelta } = data
  let messageChange = ''
  if (common < Math.min(previousCount, currentCount)) {
    messageChange = '首次变化在第 ' + (common + 1) + ' 条消息'
    if (data.changedMessageFields?.length)
      messageChange += '（' + data.changedMessageFields.join('、') + '）'
  } else if (previousCount > currentCount)
    messageChange = '末尾少了 ' + (previousCount - currentCount) + ' 条消息'
  else if (currentCount > previousCount)
    messageChange = '末尾新增 ' + (currentCount - previousCount) + ' 条消息'
  let cacheChange = '至少一次请求未取得缓存用量'
  if (cacheReadDelta === 0) cacheChange = '持平'
  else if (Number.isFinite(cacheReadDelta)) {
    cacheChange =
      (cacheReadDelta < 0 ? '回退 ' : '增加 ') +
      Math.abs(cacheReadDelta).toLocaleString() +
      ' token'
  }
  return (
    <div className="settings-stack">
      {ref && (
        <p>
          对照请求来自{ref.runId === runId ? '本次运行' : '上一次运行'} · Step #{ref.stepIndex} ·
          HTTP 尝试 {ref.attemptIndex}
        </p>
      )}
      {data.reason && <p>{data.reason}</p>}
      {common != null && (
        <p>
          上一请求的 {common} / {previousCount} 条消息在开头逐条相同
          {messageChange && '，' + messageChange}。
        </p>
      )}
      {common != null && !changedFields && <p>其他请求体字段的摘要不完整。</p>}
      {changedFields && (
        <p>
          {changedFields.length
            ? '其他请求体字段有变化：' + changedFields.join('、')
            : '其他请求体字段均相同。'}
        </p>
      )}
      {Object.hasOwn(data, 'cacheReadDelta') && (
        <p>
          服务端缓存命中 {data.previousCacheReadTokens?.toLocaleString() ?? '未知'} →{' '}
          {data.currentCacheReadTokens?.toLocaleString() ?? '未知'} token（{cacheChange}）。
        </p>
      )}
    </div>
  )
}

function PrefixComparison({ comparison }) {
  if (!comparison) return <p role="status">正在比较两次首步快照…</p>
  const section = prefixSections[comparison.section]
  const location = comparison.index == null ? section : section + ' ' + (comparison.index + 1)
  let description = comparison.reason
  if (comparison.kind === 'same') description = '可见的系统消息、工具声明和消息块相同。'
  if (comparison.kind === 'changed')
    description = `首处可见差异位于${location}，共同部分为 ${comparison.offset} 个字符。`
  else if (location && description) description = location + '：' + description
  return (
    <div className="settings-stack">
      <p>{description}</p>
      {comparison.runs?.map(({ runId, usage }, index) => (
        <p key={runId}>
          {index === 0 ? '前一次' : '最近一次'} · 服务端缓存 {formatCacheRate(usage)}
        </p>
      ))}
    </div>
  )
}

/**
 * 对话工具栏中的开发者诊断图标与快捷浮层。
 * 用于开关当前会话的完整请求快照采集，并打开当前会话的诊断查看器。
 * @param {object} props 组件属性。
 * @param {boolean} props.captureEnabled 当前会话是否正在采集快照。
 * @param {boolean} [props.disabled] 是否禁用。
 * @param {(enabled: boolean) => void | Promise<void>} props.onToggleCapture 切换采集状态回调。
 * @param {() => void} props.onOpenViewer 打开诊断查看器回调。
 * @returns {import('react').ReactElement} 诊断工具栏按钮。
 */
export function ComposerDiagnosticsMenu({
  captureEnabled,
  disabled = false,
  onToggleCapture,
  onOpenViewer
}) {
  const [open, setOpen] = useState(false)
  const capture = useSaveAction(onToggleCapture)

  function handleOpenViewer() {
    setOpen(false)
    onOpenViewer()
  }

  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant={captureEnabled ? 'secondary' : 'ghost'}
          disabled={disabled}
          aria-label="会话开发者诊断"
          title={captureEnabled ? '会话诊断（已开启快照采集）' : '会话开发者诊断'}
        >
          <Bug size={16} aria-hidden="true" />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="diag-popover" side="top" align="start" sideOffset={8}>
          <div className="diag-popover-row">
            <span>采集本会话的请求快照</span>
            <Switch
              aria-label="采集本会话的请求快照"
              checked={captureEnabled}
              disabled={capture.saving}
              onCheckedChange={capture.save}
            />
          </div>
          {capture.problem && (
            <p className="settings-error" role="alert">
              {capture.problem}
            </p>
          )}
          <p className="diag-popover-hint">采集结果只保存在内存，关闭开关或退出程序后将清空。</p>
          <Button size="sm" variant="outline" disabled={capture.saving} onClick={handleOpenViewer}>
            查看诊断与请求快照
          </Button>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

/**
 * 单层浮窗诊断查看器：展示运行列表、单步用量、三分段快照视图及受控 JSON 导出预览。
 * @param {object} props 组件属性。
 * @param {import('../../backend/client.js').BackendClient} props.client 业务客户端。
 * @param {string} props.chatId 当前会话 ID。
 * @param {string[]} [props.turnIds] 当前聊天记录中的轮次顺序，不使用诊断缓冲下标推算轮号。
 * @param {string | null} [props.initialTurnId] 初始定位的 Turn ID。
 * @param {() => void} props.onClose 关闭查看器回调。
 * @returns {import('react').ReactElement} 诊断查看器。
 */
export function DiagnosticsViewer({
  client,
  chatId,
  turnIds = [],
  initialTurnId = null,
  initialExportMode = false,
  onClose
}) {
  const [runs, setRuns] = useState([])
  const [captureEnabled, setCaptureEnabled] = useState(false)
  const capture = useSaveAction(handleToggleCapture)
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [selectedStepIndex, setSelectedStepIndex] = useState(null)
  const [tab, setTab] = useState('overview')
  const [loadedSnapshot, setSnapshot] = useState(null)
  const [comparison, setComparison] = useState(null)
  const [attemptIndex, setAttemptIndex] = useState(null)
  const [exportMode, setExportMode] = useState(initialExportMode)
  const [exportScope, setExportScope] = useState('run')
  const [includeContent, setIncludeContent] = useState(false)
  const [loadedExport, setExportPreview] = useState(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')

  const loadRuns = useCallback(
    () =>
      client.diagnostics.listChatRuns(chatId).then(
        (result) => {
          setRuns(result.runs)
          setCaptureEnabled(result.captureEnabled)
          setSelectedRunId((prev) => {
            if (prev && result.runs.some((item) => item.runId === prev)) return prev
            if (initialTurnId) {
              const matched = result.runs.findLast((item) => item.turnId === initialTurnId)
              if (matched) return matched.runId
            }
            return (
              result.runs.findLast((run) => run.kind === 'turn')?.runId ??
              result.runs.at(-1)?.runId ??
              null
            )
          })
        },
        (failure) => setError(failure.message)
      ),
    [client, chatId, initialTurnId]
  )

  useEffect(() => {
    void loadRuns()
  }, [loadRuns])

  const safety = summarizeSafetyUsage(runs)
  const selectedRun = runs.find((item) => item.runId === selectedRunId) ?? null
  const activeStep =
    selectedRun?.steps.find((step) => step.stepIndex === selectedStepIndex) ??
    (selectedRun && preferredDiagnosticStep(selectedRun))
  const targetStep = activeStep?.stepIndex
  const snapshot =
    loadedSnapshot?.runId === selectedRunId && loadedSnapshot?.stepIndex === targetStep
      ? loadedSnapshot
      : null
  const exportRunId = exportScope === 'run' ? (selectedRun?.runId ?? null) : null
  const canLoadExport = exportScope === 'chat' ? runs.length > 0 : exportRunId !== null
  const exportPreview =
    loadedExport?.chatId === chatId &&
    loadedExport.scope === exportScope &&
    loadedExport.runId === exportRunId &&
    loadedExport.preview.includeContent === includeContent
      ? loadedExport.preview
      : null
  const attempts = snapshot?.outbound?.attempts
  const defaultAttempt = activeStep && formatStepIssue(activeStep) ? activeStep.attempts : 1
  const attempt = Array.isArray(attempts)
    ? (attempts.find((item) => item.attemptIndex === (attemptIndex ?? defaultAttempt)) ??
      attempts[0])
    : null

  useEffect(() => {
    if (!selectedRunId || !targetStep) return

    let cancelled = false
    async function fetchSnapshot() {
      try {
        const data = await client.diagnostics.getStepSnapshot(chatId, selectedRunId, targetStep)
        if (!cancelled) setSnapshot(data)
      } catch (failure) {
        if (!cancelled) setError(failure.message)
      }
    }
    void fetchSnapshot()
    return () => {
      cancelled = true
    }
  }, [client, chatId, selectedRunId, targetStep])

  useEffect(() => {
    if (tab !== 'prefix') return
    let cancelled = false
    client.diagnostics.comparePromptPrefix(chatId).then(
      (result) => {
        if (!cancelled) setComparison(result)
      },
      (failure) => {
        if (!cancelled) setComparison({ kind: 'unavailable', reason: failure.message })
      }
    )
    return () => {
      cancelled = true
    }
  }, [client, chatId, tab, runs])

  useEffect(() => {
    if (!exportMode || !canLoadExport) return
    let cancelled = false
    async function fetchPreview() {
      try {
        const preview = await client.diagnostics.buildExportPreview(chatId, exportRunId, {
          scope: exportScope,
          includeContent
        })
        if (!cancelled)
          setExportPreview({ chatId, scope: exportScope, runId: exportRunId, preview })
      } catch (failure) {
        if (!cancelled) setError(failure.message)
      }
    }
    void fetchPreview()
    return () => {
      cancelled = true
    }
  }, [client, chatId, exportMode, exportScope, exportRunId, canLoadExport, includeContent])

  function selectRun(runId) {
    setSelectedRunId(runId)
    setSelectedStepIndex(null)
    setAttemptIndex(null)
  }

  function runTitle(run) {
    if (run.kind === 'manual-summary') return '手动摘要'
    const index = turnIds.indexOf(run.turnId)
    return index < 0 ? '对话运行' : '第 ' + (index + 1) + ' 轮'
  }

  async function handleToggleCapture(next) {
    setError('')
    const updated = await client.diagnostics.setChatCapture(chatId, next)
    setCaptureEnabled(updated.captureEnabled)
    await loadRuns()
  }

  async function handleClearChat() {
    setError('')
    try {
      await client.diagnostics.clearChat(chatId)
      setExportMode(false)
      setSnapshot(null)
      await loadRuns()
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function handleCopyExport() {
    if (!exportPreview) return
    try {
      await platformHost().clipboard.writeText(exportPreview.content)
      setStatusMessage('已复制脱敏 JSON 到剪贴板。')
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function handleSaveExport() {
    if (!exportPreview) return
    try {
      const saved = await platformHost().files.saveDiagnosticJson({
        filename: exportPreview.filename,
        content: exportPreview.content
      })
      if (saved) setStatusMessage('诊断快照 JSON 已保存。')
    } catch (failure) {
      setError(failure.message)
    }
  }

  function resetExportFeedback() {
    setStatusMessage('')
    setError('')
    setExportPreview(null)
  }

  function handleOpenExportPreview() {
    resetExportFeedback()
    setExportScope('run')
    setIncludeContent(false)
    setExportMode(true)
  }

  function handleExportScopeChange(event) {
    resetExportFeedback()
    setExportScope(event.target.value)
  }

  function handleIncludeContentChange(checked) {
    resetExportFeedback()
    setIncludeContent(checked === true)
  }

  return (
    <div className="diag-viewer-shell">
      {capture.problem && (
        <p role="alert" className="settings-error">
          {capture.problem}
        </p>
      )}
      <header className="diag-viewer-header">
        <div>
          <h2 className="diag-viewer-title">
            {exportMode ? '导出诊断 JSON 预览' : '会话诊断与请求快照'}
          </h2>
        </div>
        <div className="diag-viewer-actions">
          {!exportMode && (
            <>
              <label className="diag-popover-row" style={{ fontSize: 12 }}>
                <span>采集本会话快照</span>
                <Switch
                  checked={captureEnabled}
                  disabled={capture.saving}
                  onCheckedChange={capture.save}
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={!selectedRun}
                onClick={handleOpenExportPreview}
              >
                <Download size={14} aria-hidden="true" />
                导出 / 复制 JSON
              </Button>
              <Button size="sm" variant="ghost" onClick={handleClearChat}>
                <Trash2 size={14} aria-hidden="true" />
                清空缓冲
              </Button>
            </>
          )}
          {exportMode && (
            <Button size="sm" variant="outline" onClick={() => setExportMode(false)}>
              返回查看器
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" aria-label="关闭诊断查看器" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      </header>

      {exportMode ? (
        <div className="diag-export-box" role="region" aria-label="导出 JSON 预览" tabIndex={0}>
          <div className="diag-export-toolbar">
            <div className="diag-export-options">
              <fieldset className="diag-export-scope">
                <legend>导出范围</legend>
                <div className="diag-export-choices">
                  <label>
                    <input
                      type="radio"
                      name="diagnostic-export-scope"
                      value="run"
                      checked={exportScope === 'run'}
                      onChange={handleExportScopeChange}
                    />
                    当前选中的运行
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="diagnostic-export-scope"
                      value="chat"
                      checked={exportScope === 'chat'}
                      onChange={handleExportScopeChange}
                    />
                    整个会话
                  </label>
                </div>
              </fieldset>
              <label>
                <Checkbox checked={includeContent} onCheckedChange={handleIncludeContentChange} />
                包含裁剪、脱敏后的 Prompt、消息及工具内容
              </label>
            </div>
            <div className="diag-viewer-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={!exportPreview}
                onClick={handleCopyExport}
              >
                <Copy size={14} aria-hidden="true" />
                复制 JSON
              </Button>
              <Button size="sm" disabled={!exportPreview} onClick={handleSaveExport}>
                <Download size={14} aria-hidden="true" />
                导出 JSON
              </Button>
            </div>
          </div>
          {exportPreview && (
            <>
              <p className="diag-popover-hint" role="note">
                {exportScope === 'chat' && `本会话缓冲中共 ${exportPreview.runCount} 条诊断记录。`}
                {exportPreview.warning}（约 {(exportPreview.byteSize / 1024).toFixed(1)} KiB）
              </p>
              <pre className="diag-pre">{exportPreview.content}</pre>
            </>
          )}
          {statusMessage && (
            <p className="settings-update-status" role="status">
              {statusMessage}
            </p>
          )}
          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="diag-viewer-body">
          <aside className="diag-run-list" aria-label="诊断运行列表">
            {runs.length === 0 ? (
              <p className="diag-popover-hint">暂无当前会话的诊断记录。</p>
            ) : (
              [...runs].reverse().map((run) => (
                <button
                  key={run.runId}
                  type="button"
                  className="diag-run-item"
                  data-selected={run.runId === selectedRunId ? 'true' : undefined}
                  onClick={() => selectRun(run.runId)}
                >
                  <strong>
                    {runTitle(run)} · {run.status}
                  </strong>
                  <span>
                    {run.modelId || '未知模型'} · {run.steps.length} 步
                  </span>
                  <span className="diag-run-issues">{formatRunIssues(run)}</span>
                  <span style={{ opacity: 0.7 }}>
                    {new Date(run.startedAt).toLocaleTimeString()}
                  </span>
                </button>
              ))
            )}
          </aside>

          <section className="diag-detail-pane" aria-label="诊断详情" tabIndex={0}>
            {!selectedRun ? (
              <p className="diag-popover-hint">请选择左侧的一次诊断运行查看单步统计与快照。</p>
            ) : (
              <>
                {safety && (
                  <div className="diag-safety-summary">
                    <strong>本会话近期审核用量</strong>
                    <span>共 {safety.tokens.toLocaleString()} Token，已计入输出</span>
                    <p className="diag-popover-hint">
                      已上报用量的 {safety.reported} 次对话调用中，{safety.positive} 次产生审核
                      Token（{safety.percent}%）。
                      {safety.missing > 0 && `另有 ${safety.missing} 次未上报。`}
                      不含历史摘要。审核用量不能用来判断是否被拦截。
                    </p>
                  </div>
                )}
                {selectedRun.events.length > 0 && (
                  <div className="diag-badge-row">
                    {selectedRun.events.map((code) => (
                      <span key={code} className="diag-badge">
                        {DIAGNOSTIC_EVENT_LABELS[code] ?? code}
                      </span>
                    ))}
                  </div>
                )}

                <div className="diag-table-scroll">
                  <table className="diag-table">
                    <thead>
                      <tr>
                        <th>Step</th>
                        <th>阶段</th>
                        <th>状态</th>
                        <th>尝试</th>
                        <th>耗时</th>
                        <th>输入</th>
                        <th>缓存命中</th>
                        <th>写入</th>
                        <th>输出 / 推理</th>
                        <th title="safety_tokens，已计入输出。横线表示服务端未提供用量。">审核</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedRun.steps.map((step) => (
                        <tr key={step.stepIndex}>
                          <td>#{step.stepIndex}</td>
                          <td>{step.phase}</td>
                          <td>
                            {step.status}
                            {step.safetySignal && (
                              <span className="diag-filter-flag">服务端限制</span>
                            )}
                          </td>
                          <td>{step.attempts}</td>
                          <td>{step.durationMs} ms</td>
                          <td>{step.inputTokens ?? '未知'}</td>
                          <td>{formatCacheRate(step)}</td>
                          <td>{step.cacheWriteTokens ?? '—'}</td>
                          <td>
                            {step.outputTokens ?? '未知'}
                            {step.reasoningTokens !== null ? ` / ${step.reasoningTokens}` : ''}
                          </td>
                          <td>{step.safetyTokens ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="diag-step-pills">
                  {selectedRun.steps.map((step) => (
                    <Button
                      key={step.stepIndex}
                      size="xs"
                      aria-pressed={step.stepIndex === targetStep}
                      variant={step.stepIndex === targetStep ? 'secondary' : 'outline'}
                      onClick={() => {
                        setSelectedStepIndex(step.stepIndex)
                        setAttemptIndex(null)
                      }}
                    >
                      Step #{step.stepIndex}（{step.phase}）
                    </Button>
                  ))}
                </div>

                {activeStep && formatStepIssue(activeStep) && (
                  <strong className="diag-run-issues">
                    步骤 #{activeStep.stepIndex} · {formatStepIssue(activeStep)}
                  </strong>
                )}
                <DialogueSummary dialogue={activeStep?.dialogue} />
                <ControlSummary controls={activeStep?.runtimeControls} />

                <div className="diag-tabs" role="group" aria-label="快照分段">
                  <Button
                    size="xs"
                    variant={tab === 'overview' ? 'secondary' : 'ghost'}
                    onClick={() => setTab('overview')}
                  >
                    组装概览
                  </Button>
                  <Button
                    size="xs"
                    variant={tab === 'prompt' ? 'secondary' : 'ghost'}
                    onClick={() => setTab('prompt')}
                  >
                    组装后的 Prompt
                  </Button>
                  <Button
                    size="xs"
                    variant={tab === 'outbound' ? 'secondary' : 'ghost'}
                    onClick={() => setTab('outbound')}
                  >
                    出站请求（已裁剪、脱敏）
                  </Button>
                  <Button
                    size="xs"
                    variant={tab === 'prefix' ? 'secondary' : 'ghost'}
                    onClick={() => setTab('prefix')}
                  >
                    前缀对比
                  </Button>
                </div>

                {(tab === 'outbound' || tab === 'prefix') && attempts?.length > 1 && (
                  <div className="diag-step-pills" role="group" aria-label="HTTP 尝试">
                    {attempts.map((item) => (
                      <Button
                        key={item.attemptIndex}
                        size="xs"
                        variant={item === attempt ? 'secondary' : 'outline'}
                        onClick={() => setAttemptIndex(item.attemptIndex)}
                      >
                        HTTP 尝试 {item.attemptIndex}
                      </Button>
                    ))}
                  </div>
                )}
                {tab === 'prefix' ? (
                  <>
                    <h3>相邻出站请求</h3>
                    <AdjacentComparison attempt={attempt} runId={selectedRunId} />
                    <h3>最近两次生成的首步</h3>
                    <PrefixComparison comparison={comparison} />
                  </>
                ) : !snapshot ? (
                  <p className="diag-popover-hint">
                    该 Step 未采集或快照已被淘汰（轻量统计仍保留在上方表格中）。
                  </p>
                ) : tab === 'outbound' && attempt ? (
                  <>
                    <pre className="diag-pre">
                      {JSON.stringify(
                        { attempt, responseSummary: snapshot.outbound.responseSummary },
                        null,
                        2
                      )}
                    </pre>
                  </>
                ) : (
                  <pre className="diag-pre">
                    {JSON.stringify(
                      tab === 'overview'
                        ? snapshot.overview
                        : tab === 'prompt'
                          ? snapshot.prompt
                          : snapshot.outbound,
                      null,
                      2
                    )}
                  </pre>
                )}
              </>
            )}
            {error && (
              <p className="settings-error" role="alert">
                {error}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

function DialogueSummary({ dialogue }) {
  if (!dialogue) return null
  const details = [...dialogue.fixes, ...dialogue.issues]
  return (
    <div className="diag-popover-hint">
      <strong>
        台词{dialogue.mode} · {dialogue.result}
      </strong>
      {details.map(({ line, field, reason }) => (
        <div key={field + '-' + line}>
          {line && '第 ' + line + ' 句 · '}
          {field} · {reason}
        </div>
      ))}
    </div>
  )
}

function ControlSummary({ controls }) {
  if (!controls) return null
  return (
    <div className="diag-popover-hint">
      <strong>本轮持续配置 · {controls.mode}</strong>
      {controls.reason && <span>（{controls.reason}）</span>}
      {controls.fields.length > 0 && <div>发送项：{controls.fields.join('、')}</div>}
      {controls.performanceUpdate && <div>本步追加：{controls.performanceUpdate.join('、')}</div>}
    </div>
  )
}
