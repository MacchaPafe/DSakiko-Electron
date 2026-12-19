import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/button.jsx'

/**
 * 设置和运行模块分别加载。未开启实验时只加载配置界面，关闭时不清除已保存的内容。
 * @param {{entry:object}} props 由实验室提供的实时状态。
 * @returns {import('react').ReactElement} 共享设置窗口中的实验详情。
 */
export function ExperimentSettings({ entry }) {
  const { definition, active, pendingRestart } = entry
  const [Settings, setSettings] = useState(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    definition
      .loadSettings()
      .then((module) => {
        if (!cancelled) setSettings(() => module.default)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [definition, attempt])
  function retry() {
    setFailed(false)
    setAttempt((value) => value + 1)
  }
  let hint = '实验尚未运行。可以提前调整设置，开启后生效。'
  if (active) hint = '实验正在运行。调整后会自动保存。'
  if (pendingRestart) hint = '启用状态将在下次打开时更新。可以继续调整设置。'
  return (
    <section className="lab-settings">
      <div className="lab-settings-intro">
        <div className="lab-icon">
          <definition.Icon size={20} aria-hidden="true" />
        </div>
        <p>{hint}</p>
      </div>
      {failed && (
        <div role="alert" className="settings-error">
          无法加载详细设置。
          <Button size="sm" variant="ghost" onClick={retry}>
            重试
          </Button>
        </div>
      )}
      {!failed && !Settings && <p role="status">正在加载详细设置…</p>}
      {Settings && <Settings />}
    </section>
  )
}
