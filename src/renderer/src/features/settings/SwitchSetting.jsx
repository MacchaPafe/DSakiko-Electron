import { useId } from 'react'
import { Switch } from '../../components/ui/switch.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'

/** @param {object} props 开关、标题、说明及保存状态。 @returns {import('react').ReactElement} 允许同组设置在外层统一提交。 */
export function SwitchRow({ title, hint, badge, problem, ...props }) {
  const id = useId()
  const description = [hint && id + '-hint', problem && id + '-error'].filter(Boolean).join(' ')
  return (
    <>
      <div className="settings-switch-row settings-toggle-row">
        <div className="settings-switch-copy">
          <div className="settings-switch-heading">
            <label className="settings-switch-title" htmlFor={id}>
              {title}
            </label>
            {badge && <span className="settings-inline-badge">{badge}</span>}
          </div>
          {hint && <p id={id + '-hint'}>{hint}</p>}
        </div>
        <Switch {...props} id={id} aria-describedby={description || undefined} />
      </div>
      {problem && (
        <p id={id + '-error'} className="settings-error" role="alert">
          {problem}
        </p>
      )}
    </>
  )
}

/** @param {object} props 独立保存的设置及变更回调。 @returns {import('react').ReactElement} 保存中禁用，失败时就地提示。 */
export function SwitchSetting({ onChange, disabled, ...props }) {
  const { saving, problem, save } = useSaveAction(onChange)
  return (
    <article className="settings-card settings-switch-card">
      <SwitchRow
        {...props}
        problem={problem}
        disabled={disabled || saving}
        onCheckedChange={save}
      />
    </article>
  )
}
