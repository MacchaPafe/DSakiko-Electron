import { useState, useEffect, useRef } from 'react'
import { ScanLine } from 'lucide-react'
import { acceptsPrereleases } from '../../../shared/contracts/downloads.js'
import { native } from './bridge.js'

const betaKey = 'dsakiko.ui.android.beta'
const developerKey = 'dsakiko.ui.android.developer'

/** @returns {import('react').ReactElement} 更新只由用户发起，安装需再次确认。 */
export function AndroidUpdates() {
  const [app, setApp] = useState(null)
  const [beta, setBeta] = useState(false)
  const [candidate, setCandidate] = useState(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, show] = useState('')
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
  function changeBeta(event) {
    const checked = event.target.checked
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
      setDeveloper(true)
      show('已开启本机开发者模式。')
    } else if (count >= 3) show('再点 ' + (5 - count) + ' 次开启本机开发者模式。')
    else show('')
  }
  function leaveDeveloper() {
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
  return (
    <div className="android-updates">
      <button
        type="button"
        className="android-version"
        disabled={!app?.updates || !!busy}
        onClick={tapVersion}
      >
        数字小祥 · Android {app?.version} {app ? '(' + app.code + ')' : ''}
      </button>
      {app?.updates ? (
        <>
          <label>
            <input type="checkbox" checked={beta} disabled={!!busy} onChange={changeBeta} />{' '}
            接收测试版
          </label>
          <button disabled={!!busy} onClick={() => run('checkUpdate')}>
            检查更新
          </button>
          {developer && (
            <div className="android-developer">
              <button disabled={!!busy} onClick={scanCandidate}>
                <ScanLine size={18} /> 扫码检查候选
              </button>
              <button disabled={!!busy} onClick={leaveDeveloper}>
                退出开发者模式
              </button>
            </div>
          )}
          {candidate && (
            <>
              {candidate.channel === 'candidate' && (
                <small>
                  {candidate.smokeOnly ? '冒烟测试' : '验收候选'} · {candidate.candidateId} · 版本码{' '}
                  {candidate.versionCode}
                </small>
              )}
              <strong>
                {candidate.versionName} · {(candidate.size / 1e6).toFixed(1)} MB
              </strong>
              <p>{candidate.notes}</p>
              <button
                disabled={!!busy}
                onClick={() => run(ready ? 'installUpdate' : 'downloadUpdate')}
              >
                {ready ? '安装更新' : '下载安装包'}
              </button>
              {ready && (
                <details>
                  <summary>安装遇到问题？</summary>
                  <p>如果安装器提示需要授权，可打开安装来源设置。也可以保存 APK 后手动安装。</p>
                  <button disabled={!!busy} onClick={() => run('installSettings')}>
                    安装来源设置
                  </button>
                  <button disabled={!!busy} onClick={() => run('exportUpdate')}>
                    另存安装包
                  </button>
                  <button disabled={!!busy} onClick={() => run('downloadUpdate')}>
                    重新下载
                  </button>
                </details>
              )}
            </>
          )}
          {['checkUpdate', 'downloadUpdate'].includes(busy) && (
            <button onClick={() => native('cancelUpdate')}>
              {busy === 'checkUpdate' ? '检查中…' : '下载中…'} · 取消
            </button>
          )}
        </>
      ) : (
        app && <small>当前为测试构建，请手动安装更新包</small>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
