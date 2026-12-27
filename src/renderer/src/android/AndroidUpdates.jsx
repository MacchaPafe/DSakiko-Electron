import { useState, useEffect, useRef } from 'react'
import { ScanLine } from 'lucide-react'
import { acceptsPrereleases } from '../../../shared/contracts/downloads.js'
import { Button } from '../components/ui/button.jsx'
import { SwitchSetting } from '../features/settings/SwitchSetting.jsx'
import { formatBytes } from '../features/setup/presentation.js'
import '../features/settings/settings.css'
import { clearSamples } from './connectivity.js'
import { native } from './bridge.js'

const betaKey = 'dsakiko.ui.android.beta'
const developerKey = 'dsakiko.ui.android.developer'

/** @typedef {{source:string,httpCode:number|null,elapsedMs:number,reason:string}} IndexAttempt 一次实际发出的索引请求。 */
/** @param {{report:{channel:string,candidateId?:string,attempts:IndexAttempt[]}}} props 本次检查的来源与结果。 */
function CheckDetails({ report }) {
  const channel = report.channel === 'beta' ? '测试版' : '稳定版'
  return (
    <details className="android-check-details">
      <summary>检查详情</summary>
      <small>{report.candidateId ? '候选 · ' + report.candidateId : channel}</small>
      <ul>
        {report.attempts.map(({ source, httpCode, elapsedMs, reason }) => (
          <li key={source}>
            <strong>{source}</strong>
            <small>{elapsedMs} ms</small>
            <p>
              {httpCode ? 'HTTP ' + httpCode : '无 HTTP 响应'} · {reason}
            </p>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** @param {{webviewVersion?:string}} props 本机系统组件版本。 @returns {import('react').ReactElement} 更新只由用户发起，安装需再次确认。 */
export function AndroidUpdates({ webviewVersion }) {
  const [app, setApp] = useState(null)
  const [beta, setBeta] = useState(false)
  const [candidate, setCandidate] = useState(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, show] = useState('')
  const [report, setReport] = useState(null)
  const [developer, setDeveloper] = useState(() => localStorage.getItem(developerKey) === 'true')
  const taps = useRef({ count: 0, last: 0 })
  useEffect(() => {
    native('appVersion')
      .then((info) => {
        if (info.updates) {
          // 与桌面端一致，首次选择跟随安装包，之后升级不覆盖已有选择。
          const saved = localStorage.getItem(betaKey)
          const enabled = acceptsPrereleases(saved === null ? null : saved === 'true', info.version)
          if (saved === null) localStorage.setItem(betaKey, String(enabled))
          setBeta(enabled)
        }
        setApp(info)
      })
      .catch((e) => show(e.message))
  }, [])
  function changeBeta(checked) {
    setReport(null)
    localStorage.setItem(betaKey, String(checked))
    setBeta(checked)
    setCandidate(null)
    setReady(false)
    show('')
  }
  function tapVersion() {
    if (developer) return
    const now = Date.now()
    const count = now - taps.current.last < 1500 ? taps.current.count + 1 : 1
    taps.current = { count, last: now }
    if (count >= 5) {
      localStorage.setItem(developerKey, 'true')
      void native('traceMode', { enabled: true }).catch(() => {})
      setDeveloper(true)
      show('已开启本机开发者模式。')
    } else if (count >= 3) show('再点 ' + (5 - count) + ' 次开启本机开发者模式。')
    else show('')
  }
  function leaveDeveloper() {
    setReport(null)
    clearSamples()
    void native('traceMode', { enabled: false }).catch(() => {})
    localStorage.removeItem(developerKey)
    setDeveloper(false)
    taps.current.count = 0
    if (candidate?.channel === 'candidate') {
      setCandidate(null)
      setReady(false)
    }
    show('已退出本机开发者模式。')
  }
  async function scanCandidate() {
    setReport(null)
    setBusy('scan')
    show('')
    try {
      const id = await native('scan', { candidate: true })
      if (id == null) return
      if (!id) return show('未读到二维码，请检查相机权限或从相册选择。')
      if (!/^[1-9]\d{0,19}-[1-9]\d{0,9}$/.test(id))
        return show('请扫描 Android 构建摘要中的候选二维码。')
      await run('checkUpdate', id)
    } catch (error) {
      show(error.message)
    } finally {
      setBusy('')
    }
  }
  async function run(op, candidateId) {
    setBusy(op)
    show('')
    if (op === 'checkUpdate') {
      setReport(null)
      setReady(false)
      setCandidate(null)
    }
    try {
      const request = candidateId
        ? { channel: 'candidate', candidateId }
        : { channel: beta ? 'beta' : 'stable' }
      const result = await native(
        op,
        op === 'checkUpdate' ? request : { sha256: candidate?.sha256 }
      )
      if (op === 'checkUpdate') {
        if (result.attempts?.length) setReport({ ...request, attempts: result.attempts })
        if (result.checkProblem) return show(result.checkProblem)
        if (candidateId && !result.available)
          return show(result.emptyChannel ? '候选不存在或已过期。' : '候选版本码不高于当前安装包。')
        setCandidate(result.available ? result : null)
        if (!result.available)
          show(result.emptyChannel ? '当前渠道暂无可用更新。' : '当前已是最新版本。')
      } else if (op === 'downloadUpdate') {
        setReady(true)
        show('安装包已下载完成，点击「安装更新」即可安装。')
      } else if (op === 'installUpdate') {
        show('正在打开系统安装界面。')
      } else if (op === 'exportUpdate' && result) {
        show('安装包已保存，可从文件管理器打开。')
      }
    } catch (e) {
      show(e.message)
    } finally {
      setBusy('')
    }
  }
  const checking = busy === 'checkUpdate'
  const downloading = busy === 'downloadUpdate'
  const cancellable = checking || downloading
  const developerVisible = developer && app?.updates
  function cancel() {
    void native('cancelUpdate').catch((error) => show(error.message))
  }
  return (
    <div className="android-updates settings-stack">
      <article className="settings-card settings-stack">
        <div className="android-version-row">
          <button
            type="button"
            className="android-version"
            disabled={!app?.updates || !!busy}
            onClick={tapVersion}
          >
            <strong>数字小祥</strong>
            <span>
              Android {app?.version}
              {developerVisible && ' (' + app.code + ')'}
            </span>
          </button>
          {app?.updates && (
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy && !checking}
              onClick={checking ? cancel : () => run('checkUpdate')}
            >
              {checking ? '取消检查' : '检查更新'}
            </Button>
          )}
        </div>
        {webviewVersion && <small>系统 WebView {webviewVersion}</small>}
        {app && !app.updates && <small>当前为测试构建，请手动安装更新包</small>}
        {candidate && (
          <div className="android-update-result settings-stack">
            {candidate.channel === 'candidate' && (
              <small>
                {candidate.smokeOnly ? '冒烟测试' : '验收候选'} · {candidate.candidateId} · 版本码{' '}
                {candidate.versionCode}
              </small>
            )}
            <strong>
              {candidate.versionName} · {formatBytes(candidate.size)}
            </strong>
            {candidate.notes && <p>{candidate.notes}</p>}
            {downloading ? (
              <Button variant="outline" onClick={cancel}>
                取消下载
              </Button>
            ) : (
              <Button
                disabled={!!busy}
                onClick={() => run(ready ? 'installUpdate' : 'downloadUpdate')}
              >
                {ready ? '安装更新' : '下载安装包'}
              </Button>
            )}
            {ready && !downloading && (
              <details>
                <summary>安装遇到问题？</summary>
                <p>如果安装器提示需要授权，可打开安装来源设置。也可以保存 APK 后手动安装。</p>
                <Button variant="outline" disabled={!!busy} onClick={() => run('installSettings')}>
                  安装来源设置
                </Button>
                <Button variant="outline" disabled={!!busy} onClick={() => run('exportUpdate')}>
                  另存安装包
                </Button>
                <Button variant="outline" disabled={!!busy} onClick={() => run('downloadUpdate')}>
                  重新下载
                </Button>
              </details>
            )}
          </div>
        )}
        {cancellable && <p role="status">{checking ? '正在检查更新…' : '正在下载…'}</p>}
        {message && <p role="status">{message}</p>}
        {developerVisible && report && <CheckDetails report={report} />}
      </article>
      {app?.updates && (
        <SwitchSetting
          title="接收测试版更新"
          hint="提前体验新功能，测试版可能不够稳定。"
          checked={beta}
          disabled={!!busy}
          onChange={changeBeta}
        />
      )}
      {developerVisible && (
        <div className="android-developer settings-stack">
          <h3>开发者选项</h3>
          <article className="settings-card">
            <Button variant="outline" disabled={!!busy} onClick={scanCandidate}>
              <ScanLine size={18} /> 扫码检查候选
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={leaveDeveloper}>
              退出开发者模式
            </Button>
          </article>
        </div>
      )}
    </div>
  )
}
