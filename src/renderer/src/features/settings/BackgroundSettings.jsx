import { useEffect, useState } from 'react'
import { Choice } from '../../components/ui/Choice.jsx'
import { platformHost } from '../../host/platform.js'
import { SwitchRow } from './SwitchSetting.jsx'

const dockOptions = [
  { value: 'dock', label: '保留在程序坞' },
  { value: 'menu', label: '仅在菜单栏显示' }
]

/** @param {{mac:boolean}} props macOS 独有程序坞选项，Windows 沿用托盘偏好。
 * @returns {import('react').ReactElement|null} 本机后台行为和系统登录项。
 */
export function BackgroundSettings({ mac }) {
  const controls = platformHost().windowControls
  const [state, setState] = useState(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let active = true
    controls
      .getBackgroundSettings()
      .then((next) => {
        if (active) setState(next)
      })
      .catch(() => {
        if (active) setProblem('暂时无法读取后台设置。')
      })
    return () => {
      active = false
    }
  }, [controls])

  async function change(key, value) {
    setSaving(true)
    setProblem('')
    try {
      const next = await controls.setBackgroundSetting(key, value)
      setState(next)
      if (key === 'login' && !next.needsApproval && next.login !== value)
        setProblem('登录项未生效，请检查系统启动项设置。')
    } catch {
      setProblem('未能修改后台设置，请重试。')
    } finally {
      setSaving(false)
    }
  }

  if (!state) return problem ? <p role="alert">{problem}</p> : null
  return (
    <>
      {mac && (
        <article className="settings-card settings-switch-card">
          <div className="settings-switch-row settings-reply-language-row">
            <div className="settings-switch-copy">
              <h4>关闭窗口时</h4>
              <p>
                {state.menuOnly
                  ? '关闭窗口后隐藏程序坞图标，可从菜单栏重新打开。'
                  : '关闭窗口后继续在后台运行，点击程序坞图标可随时打开。'}
              </p>
            </div>
            <Choice
              segmented
              label="关闭窗口时"
              options={dockOptions}
              value={state.menuOnly ? 'menu' : 'dock'}
              disabled={saving}
              onChange={(value) => change('menuOnly', value === 'menu')}
            />
          </div>
        </article>
      )}
      <article className="settings-card settings-switch-card">
        <SwitchRow
          title="后台隐藏后进入轻量模式"
          hint="窗口隐藏 5 分钟后自动释放界面以节省内存，不影响设备连接和后台任务。"
          checked={state.release}
          disabled={saving}
          onCheckedChange={(value) => change('release', value)}
        />
      </article>
      <article className="settings-card settings-switch-card">
        <SwitchRow
          title="启动后直接在后台运行"
          hint={
            mac
              ? '打开应用时不弹出主窗口，需要时可从菜单栏打开。'
              : '打开应用时不弹出主窗口，需要时可从系统托盘打开。'
          }
          checked={state.startHidden}
          disabled={saving}
          onCheckedChange={(value) => change('startHidden', value)}
        />
      </article>
      {state.login !== null && (
        <article className="settings-card settings-switch-card">
          <SwitchRow
            title="登录时自动启动"
            checked={state.login}
            hint={state.needsApproval ? '请在系统设置的「登录项与扩展」中允许启动。' : undefined}
            disabled={saving}
            onCheckedChange={(value) => change('login', value)}
          />
        </article>
      )}
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </>
  )
}
