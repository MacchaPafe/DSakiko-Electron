import { useState, useEffect } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { platformHost } from '../../host/platform.js'
import { SwitchRow } from '../settings/SwitchSetting.jsx'
import { useLaboratory } from './context.js'

function experimentStatus(entry, action) {
  if (entry.error) return entry.active ? '仍在运行' : '未启用'
  if (entry.busy) return '正在更新…'
  if (entry.pendingRestart) return action + (entry.active ? '后关闭' : '后开启')
  if (entry.active) return '运行中'
  return entry.definition.activation === 'restart' ? action + '生效' : '即时生效'
}

function ExperimentRow({ entry, change, onConfigure }) {
  const action = platformHost().restart?.kind === 'page' ? '刷新' : '重启'
  const { definition, desired, error } = entry
  const scope = definition.scope === 'device' ? '本设备' : '所有设备'
  function toggle(next) {
    void change(definition.id, next)
  }
  return (
    <article className="lab-item settings-card" aria-label={definition.title}>
      <div className="lab-icon">
        <definition.Icon size={20} aria-hidden="true" />
      </div>
      <div>
        <SwitchRow
          title={definition.title}
          checked={desired}
          onCheckedChange={toggle}
          hint={definition.description}
          problem={error}
        />
      </div>
      <div className="lab-detail">
        <span>{scope}</span>
        <span role="status" data-active={entry.active}>
          {experimentStatus(entry, action)}
        </span>
        {error && (
          <Button size="sm" variant="ghost" onClick={() => toggle(desired)}>
            重试
          </Button>
        )}
        {definition.loadSettings && (
          <Button
            size="sm"
            variant="ghost"
            className="lab-configure"
            data-lab-configure={definition.id}
            onClick={() => onConfigure(definition.id)}
          >
            详细设置 <ChevronRight size={14} aria-hidden="true" />
          </Button>
        )}
      </div>
    </article>
  )
}

function RestartNotice({ busy }) {
  const [confirming, setConfirming] = useState(false)
  const [problem, setProblem] = useState('')
  const [restarting, setRestarting] = useState(false)
  const host = platformHost()
  const isDesktop = host.restart?.kind === 'application'
  // 浏览器不一定会对取消的导航抛错，保留原页面时允许用户再次尝试。
  useEffect(() => {
    if (!restarting || isDesktop) return
    const timer = setTimeout(() => {
      setRestarting(false)
      setProblem('页面没有完成刷新，请重试。设置已保存，下次打开时生效。')
    }, 8000)
    return () => clearTimeout(timer)
  }, [restarting, isDesktop])
  async function restart() {
    setRestarting(true)
    setProblem('')
    try {
      await host.restart.run()
    } catch {
      setRestarting(false)
      setProblem('暂时无法' + action + '。设置已保存，下次打开时生效。')
    }
  }

  const action = isDesktop ? '重启' : '刷新'
  return (
    <div className="lab-restart">
      <p role="status">
        {confirming
          ? action + '会中断演出，未发送的草稿或附件可能丢失。'
          : '设置已保存，可以等下次' + (isDesktop ? '启动' : '打开页面') + '时生效。'}
      </p>
      {confirming && (
        <Button
          size="sm"
          variant="ghost"
          disabled={restarting}
          onClick={() => setConfirming(false)}
        >
          稍后
        </Button>
      )}
      {host.restart && (
        <Button
          size="sm"
          disabled={restarting || busy}
          onClick={confirming ? restart : () => setConfirming(true)}
        >
          {restarting ? '正在' + action + '…' : (confirming ? '确认' : '立即') + action}
        </Button>
      )}
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

/** @param {{onConfigure:(id:string)=>void}} props 打开同一浮窗内的实验配置。 @returns {import('react').ReactElement} 实验状态就地显示，离开页面可稍后重启。 */
export function LaboratoryPage({ onConfigure }) {
  const { entries, change } = useLaboratory()
  const pending = entries.filter((item) => item.pendingRestart)
  const running = entries.filter((entry) => entry.active).length
  return (
    <section className="lab-page" aria-label="实验项目">
      <header className="lab-summary">
        <div>
          <h3>{running ? '正在运行 ' + running + ' 项实验' : '试用新功能'}</h3>
          <p>实验功能可能调整。即使关闭实验，相关功能的数据也不会被清除。</p>
        </div>
        <svg viewBox="0 0 112 48" aria-hidden="true">
          <path d="M0 24H112" stroke="currentColor" opacity=".25" />
          {[2, 4, 8, 5, 14, 22, 11, 6, 13, 8, 3, 6, 10, 5, 2].map((v, i) => (
            <path
              key={i}
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              d={`M${5 + i * 6} ${24 - v}v${2 * v}`}
            />
          ))}
          <path
            fill="var(--primary)"
            d="M101 12Q101 24 112 24Q101 24 101 36Q101 24 90 24Q101 24 101 12"
          />
        </svg>
      </header>
      {entries.map((entry) => (
        <ExperimentRow
          key={entry.definition.id}
          entry={entry}
          change={change}
          onConfigure={onConfigure}
        />
      ))}
      {pending.length > 0 && (
        <RestartNotice
          key={pending.map((entry) => entry.definition.id).join(',')}
          busy={entries.some((entry) => entry.busy)}
        />
      )}
    </section>
  )
}
