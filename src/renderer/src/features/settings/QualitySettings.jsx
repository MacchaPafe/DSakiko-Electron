import { useId, useSyncExternalStore } from 'react'
import { Leaf, Scale, Sparkles, SlidersHorizontal, MonitorSmartphone } from 'lucide-react'
import { frameRates, resolutions } from '../../../../shared/contracts/stage-quality.js'
import { stageQuality, qualityValues } from '../../performance/stage-quality.js'
import { Choice } from '../../components/ui/Choice.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'
import { platformHost } from '../../host/platform.js'
import { SwitchRow } from './SwitchSetting.jsx'
import './quality-settings.css'

const presets = [
  { value: 'power', label: '节能', Icon: Leaf },
  { value: 'balanced', label: '均衡', Icon: Scale },
  { value: 'high', label: '高画质', Icon: Sparkles },
  { value: 'custom', label: '自定义', Icon: SlidersHorizontal }
]
const fpsOptions = frameRates.map((value) => ({ value, label: value + ' FPS' }))
const resolutionOptions = resolutions.map((value) => ({ value, label: value + '×' }))
const lightOptions = [
  { value: 'off', label: '关闭' },
  { value: 'ambient', label: '仅环境色' },
  { value: 'full', label: '完整' }
]
const idleOptions = [
  { value: 15, label: '15 FPS' },
  { value: 30, label: '30 FPS' },
  { value: 0, label: '跟随上限' }
]

function QualityRow({ title, hint, options, value, disabled, onChange }) {
  const description = useId()
  return (
    <div className="settings-switch-row quality-choice">
      <div className="settings-switch-copy">
        <h4>{title}</h4>
        <p id={description}>{hint}</p>
      </div>
      <Choice
        segmented
        label={title}
        describedBy={description}
        options={options}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  )
}

/** @returns {import('react').ReactElement} 设备画质预设、渲染和空闲节能选项。 */
export function QualitySettings() {
  const store = stageQuality()
  const preference = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const values = qualityValues(preference)
  const { save, saving, problem } = useSaveAction(store.save)
  const desktop = Boolean(platformHost().windowControls)
  const pending = values.antialias !== store.startupAntialias
  const idleHint =
    !values.idleFps || values.idleFps === values.fps
      ? '空闲时保持当前上限，选择更低的帧率可省电。'
      : '空闲 10 秒后降帧，交互或播放动作时恢复。'
  const restartHint = desktop || platformHost().computer ? '下次启动应用后生效' : '刷新页面后生效'

  function change(key) {
    return (value) => {
      if (value !== values[key]) void save({ [key]: value })
    }
  }

  return (
    <div className="quality-settings">
      <section aria-label="画质预设">
        <h3>画质预设</h3>
        <div
          className="segmented-tabs settings-segment quality-presets"
          role="group"
          aria-label="画质预设"
        >
          {presets.map(({ value, label, Icon }) => (
            <button
              type="button"
              key={value}
              aria-pressed={preference.preset === value}
              data-state={preference.preset === value ? 'active' : 'inactive'}
              disabled={saving}
              onClick={() => {
                if (value !== preference.preset) void save({ preset: value })
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </section>
      <section aria-label="渲染设置">
        <h3>渲染设置</h3>
        <div className="settings-card quality-rows">
          <QualityRow
            title="帧率上限"
            hint="实际帧率受设备性能和屏幕刷新率限制。"
            options={fpsOptions}
            value={values.fps}
            disabled={saving}
            onChange={change('fps')}
          />
          <QualityRow
            title="渲染倍率上限"
            hint="高分屏上降低倍率可减少显卡负担。"
            options={resolutionOptions}
            value={values.resolution}
            disabled={saving}
            onChange={change('resolution')}
          />
          <SwitchRow
            title="抗锯齿"
            hint="让角色轮廓更平滑。"
            badge={pending ? restartHint : undefined}
            checked={values.antialias}
            disabled={saving}
            onCheckedChange={change('antialias')}
          />
          <QualityRow
            title="场景光照"
            hint="环境色随背景变化，完整光照还会模拟侧光。"
            options={lightOptions}
            value={values.lighting}
            disabled={saving}
            onChange={change('lighting')}
          />
        </div>
      </section>
      <section aria-label="节能设置">
        <h3>节能设置</h3>
        <div className="settings-card quality-rows">
          <QualityRow
            title="空闲时帧率"
            hint={idleHint}
            options={idleOptions}
            value={values.idleFps}
            disabled={saving}
            onChange={change('idleFps')}
          />
        </div>
      </section>
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
      <p className="quality-device-note">
        <MonitorSmartphone size={15} aria-hidden="true" />
        {desktop || platformHost().computer
          ? '画质设置仅保存在这台设备上。'
          : '画质设置仅保存在此设备的当前浏览器中。'}
      </p>
    </div>
  )
}
