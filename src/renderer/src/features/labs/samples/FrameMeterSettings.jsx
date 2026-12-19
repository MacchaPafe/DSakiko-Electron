import { Choice } from '../../../components/ui/Choice.jsx'
import { useSaveAction } from '../../../components/ui/use-save-action.js'
import { SwitchRow } from '../../settings/SwitchSetting.jsx'
import { useFrameOptions, saveFrameOptions } from './frame-options.js'

const positions = [
  { value: 'left', label: '左上' },
  { value: 'center', label: '顶部居中' },
  { value: 'right', label: '右上' }
]
const intervals = [
  { value: 250, label: '0.25 秒' },
  { value: 750, label: '0.75 秒' },
  { value: 2000, label: '2 秒' }
]

/** @returns {import('react').ReactElement} 仅编辑设备选项，打开设置不会加载帧率计。 */
export default function FrameMeterSettings() {
  const options = useFrameOptions()
  const { saving, problem, save } = useSaveAction((patch) =>
    saveFrameOptions({ ...options, ...patch })
  )
  return (
    <div className="settings-stack">
      <article className="settings-card settings-switch-row settings-reply-language-row">
        <h4>显示位置</h4>
        <Choice
          segmented
          label="显示位置"
          options={positions}
          disabled={saving}
          value={options.position}
          onChange={(position) => save({ position })}
        />
      </article>
      <article className="settings-card settings-switch-row settings-reply-language-row">
        <div className="settings-switch-copy">
          <h4>采样间隔</h4>
          <p>间隔越短，帧率变化越快反映在读数上。</p>
        </div>
        <Choice
          segmented
          label="采样间隔"
          options={intervals}
          disabled={saving}
          value={options.interval}
          onChange={(interval) => save({ interval })}
        />
      </article>
      <article className="settings-card">
        <SwitchRow
          title="显示平均帧时间"
          hint="分别显示舞台绘制和页面动画回调的平均间隔，单位为毫秒。"
          checked={options.showTime}
          disabled={saving}
          onCheckedChange={(showTime) => save({ showTime })}
        />
      </article>
      {problem && (
        <p role="alert" className="settings-error">
          设置未保存，请重新选择。{problem}
        </p>
      )}
    </div>
  )
}
