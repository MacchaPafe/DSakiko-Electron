import { useCallback, useEffect, useId, useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import { ScenarioCatalog } from './ScenarioCatalog.jsx'
import { FakeScenarioSelect } from './FakeScenarioSelect.jsx'
import './diagnostics.css'

/* global __ENABLE_FAKE_DIAGNOSTICS__ */
const FAKE_BUILD_ENABLED = __ENABLE_FAKE_DIAGNOSTICS__

/**
 * 设置页「开发者诊断」分组。
 * 公开发行包渲染诊断开关和真实模型剧本；本地开发与独立测试构建另有 Fake 控制台。
 * @param {object} props 组件属性。
 * @param {import('../../backend/client.js').BackendClient} props.client 业务客户端。
 * @param {object} props.settings 全局设置快照。
 * @param {import('../../../../shared/contracts/conversation.js').ChatSummary[]} props.chats 对话列表。
 * @param {string | null} props.currentChatId 当前选中的会话 ID。
 * @param {(chatId: string, characterId: string) => Promise<void>} [props.onOpenChat] 创建诊断会话后切换回调。
 * @returns {import('react').ReactElement} 开发者诊断设置页。
 */
export function DiagnosticsSettings({
  client,
  settings,
  chats,
  currentChatId,
  onOpenChat,
  realScenarios
}) {
  const enabledSwitchId = useId()
  const summarySwitchId = useId()
  const paletteSwitchId = useId()
  const [diagState, setDiagState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [requestedChatId, setRequestedChatId] = useState(null)
  const [scenarioDraft, setScenarioDraft] = useState(null)

  const refreshState = useCallback(
    () => client.diagnostics.getState().then(setDiagState, (failure) => setError(failure.message)),
    [client]
  )

  useEffect(() => {
    void refreshState()
  }, [refreshState, settings?.diagnostics?.enabled, settings?.diagnostics?.showUsageSummary])

  const diagnosticChats = chats.filter((chat) => chat.diagnostic === true)
  const selectedChatId =
    diagnosticChats.find((chat) => chat.id === requestedChatId)?.id ??
    diagnosticChats.find((chat) => chat.id === currentChatId)?.id ??
    diagnosticChats[0]?.id ??
    ''
  const fake = diagState?.fakeServer
  const selectedScenario =
    scenarioDraft?.chatId === selectedChatId ? scenarioDraft : fake?.chatScenarios[selectedChatId]
  const scenarioId = selectedScenario?.scenarioId ?? 'format_repair'
  const fault = selectedScenario?.fault ?? {}

  function editScenario(nextId) {
    setScenarioDraft({ chatId: selectedChatId, scenarioId: nextId, fault })
  }

  function editFault(key, value) {
    setScenarioDraft({ chatId: selectedChatId, scenarioId, fault: { ...fault, [key]: value } })
  }

  function scenarioFault() {
    return {
      delayMs: Number(fault.delayMs) || 0,
      httpStatus: Number(fault.httpStatus) || null,
      httpErrorCount: Number(fault.httpErrorCount) || 0,
      interruptStream: scenarioId === 'slow_stream' && fault.interruptStream === true,
      compressionThresholdTokens: Number(fault.compressionThresholdTokens) || null
    }
  }

  async function handleToggleEnabled(nextChecked) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await client.settings.update({ diagnostics: { enabled: nextChecked } })
      await refreshState()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleSummary(nextChecked) {
    setError('')
    setBusy(true)
    try {
      await client.settings.update({ diagnostics: { showUsageSummary: nextChecked } })
      await refreshState()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleTogglePalette(checked) {
    setError('')
    try {
      await client.settings.update({ diagnostics: { commandPalette: checked } })
    } catch (failure) {
      setError(failure.message)
    }
  }

  async function handleStartFakeServer() {
    if (!FAKE_BUILD_ENABLED) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const next = await client.diagnostics.startFakeServer()
      setDiagState((prev) => (prev ? { ...prev, fakeServer: next } : prev))
      setNotice('Fake 诊断服务已启动。')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleStopFakeServer() {
    if (!FAKE_BUILD_ENABLED) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const next = await client.diagnostics.stopFakeServer()
      setDiagState((prev) => (prev ? { ...prev, fakeServer: next } : prev))
      setNotice('Fake 诊断服务已停止，临时连接和剧本已清除。')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateDiagnosticChat() {
    if (!FAKE_BUILD_ENABLED) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      // HTTP 调用以 JSON 传输位置参数，显式传入 null 表示使用默认角色。
      const created = await client.diagnostics.createDiagnosticChat(null, {
        scenarioId,
        fault: scenarioFault()
      })
      await onOpenChat?.(created.chatId, created.characterId)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleApplyScenario() {
    if (!FAKE_BUILD_ENABLED) return
    if (!selectedChatId) {
      setError('请先新建并选择一个诊断会话。')
      return
    }
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const next = await client.diagnostics.setFakeScenario(
        selectedChatId,
        scenarioId,
        scenarioFault()
      )
      setDiagState((prev) => (prev ? { ...prev, fakeServer: next } : prev))
      setScenarioDraft(null)
      setNotice('已为所选会话设置后续发送使用的剧本。')
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  const persistedEnabled = Boolean(settings?.diagnostics?.enabled)
  const showUsageSummary = settings?.diagnostics?.showUsageSummary !== false

  return (
    <div className="settings-stack diagnostics-settings">
      <section aria-label="开发者模式开关">
        <h3>开发者模式</h3>
        <div className="settings-stack">
          <article className="settings-card settings-switch-card">
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <label className="settings-switch-title" htmlFor={enabledSwitchId}>
                  启用开发者诊断模式
                </label>
                <p>
                  开启后可以测试缓存率、查看工具运行情况、检查模型能否使用工具等。一般用户不需要开启。
                  {diagState?.envOverride ? '（当前运行由环境变量强制开启）' : ''}
                </p>
              </div>
              <Switch
                id={enabledSwitchId}
                checked={persistedEnabled}
                disabled={busy}
                onCheckedChange={handleToggleEnabled}
              />
            </div>
          </article>
          <article className="settings-card settings-switch-card">
            <div className="settings-switch-row">
              <label className="settings-switch-title" htmlFor={paletteSwitchId}>
                启用输入框 $ 开发者命令
              </label>
              <Switch
                id={paletteSwitchId}
                checked={settings?.diagnostics?.commandPalette !== false}
                disabled={busy}
                onCheckedChange={handleTogglePalette}
              />
            </div>
          </article>

          <article className="settings-card settings-switch-card">
            <div className="settings-switch-row">
              <div className="settings-switch-copy">
                <label className="settings-switch-title" htmlFor={summarySwitchId}>
                  显示对话缓存率
                </label>
                <p>在回复下方显示回复的缓存命中率、输出 Token 与生成次数。</p>
              </div>
              <Switch
                id={summarySwitchId}
                checked={showUsageSummary}
                disabled={busy}
                onCheckedChange={handleToggleSummary}
              />
            </div>
          </article>
        </div>
      </section>

      {realScenarios && <ScenarioCatalog {...realScenarios} />}

      {FAKE_BUILD_ENABLED && fake?.available && (
        <section aria-label="LLM 诊断服务">
          <h3>模拟 LLM 回复服务器（测试用）</h3>
          <div className="settings-stack">
            <article className="settings-card">
              <div className="settings-update-row">
                <div className="settings-update-meta">
                  <h4>本地 Fake Server</h4>
                  <p>{fake.running ? `运行中：${fake.baseUrl}` : '已停止。'}</p>
                </div>
                <div className="settings-update-actions">
                  {fake.running ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={handleStopFakeServer}
                    >
                      停止服务
                    </Button>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={handleStartFakeServer}>
                      启动服务
                    </Button>
                  )}
                </div>
              </div>

              <div className="diag-fake-grid">
                <label className="diag-fake-field">
                  <span>目标诊断会话</span>
                  <select
                    value={selectedChatId}
                    disabled={busy || !diagnosticChats.length}
                    onChange={(event) => {
                      setScenarioDraft(null)
                      setRequestedChatId(event.target.value)
                    }}
                  >
                    <option value="" disabled>
                      暂无诊断会话
                    </option>
                    {diagnosticChats.map((chat) => (
                      <option key={chat.id} value={chat.id}>
                        {chat.title || chat.id}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="diag-fake-field">
                  <span>剧本</span>
                  <FakeScenarioSelect value={scenarioId} disabled={busy} onChange={editScenario} />
                </label>
              </div>
              <details className="diag-fake-advanced">
                <summary>高级选项</summary>
                <div className="diag-fake-grid">
                  <label className="diag-fake-field">
                    <span>模拟延迟（ms）</span>
                    <input
                      type="number"
                      min="0"
                      max="30000"
                      disabled={busy}
                      value={fault.delayMs ?? 0}
                      onChange={(event) => editFault('delayMs', event.target.value)}
                    />
                  </label>

                  <label className="diag-fake-field">
                    <span>模拟 HTTP 错误</span>
                    <select
                      disabled={busy}
                      value={fault.httpStatus ?? ''}
                      onChange={(event) => editFault('httpStatus', event.target.value)}
                    >
                      <option value="">无错误</option>
                      <option value="429">429 限流</option>
                      <option value="500">500 服务错误</option>
                    </select>
                  </label>

                  <label className="diag-fake-field">
                    <span>连续错误次数</span>
                    <input
                      type="number"
                      min="0"
                      max="5"
                      disabled={busy}
                      value={fault.httpErrorCount ?? 0}
                      onChange={(event) => editFault('httpErrorCount', event.target.value)}
                    />
                  </label>

                  <label className="diag-fake-field">
                    <span>每轮摘要阈值（Token）</span>
                    <input
                      type="number"
                      min="1"
                      max="32000"
                      placeholder="沿用会话设置"
                      disabled={busy}
                      value={fault.compressionThresholdTokens ?? ''}
                      onChange={(event) =>
                        editFault('compressionThresholdTokens', event.target.value)
                      }
                    />
                  </label>

                  {scenarioId === 'slow_stream' && (
                    <label className="diag-popover-row">
                      首块后断开连接
                      <Switch
                        aria-label="首块后断开连接"
                        checked={fault.interruptStream === true}
                        disabled={busy}
                        onCheckedChange={(value) => editFault('interruptStream', value)}
                      />
                    </label>
                  )}
                </div>
              </details>
              <div className="diag-fake-actions">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !selectedChatId || !fake.running}
                  onClick={handleApplyScenario}
                >
                  应用到所选会话
                </Button>
                <Button size="sm" disabled={busy} onClick={handleCreateDiagnosticChat}>
                  新建并打开诊断会话
                </Button>
              </div>
            </article>
          </div>
        </section>
      )}

      {notice && (
        <p className="settings-update-status" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
