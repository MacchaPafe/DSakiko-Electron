import { SelectField } from '../../components/ui/SelectField.jsx'
import { FAKE_DIAGNOSTIC_SCENARIOS } from '../../../../shared/contracts/diagnostics.js'

/** @param {object} props 剧本选择值、回调和显示选项。 @returns {import('react').ReactElement} 可搜索的 Fake 剧本选择框。 */
export function FakeScenarioSelect({ value, onChange, disabled, compact = false }) {
  const options = FAKE_DIAGNOSTIC_SCENARIOS.map(({ id, title, description }) => ({
    value: id,
    label: title,
    keywords: [id, description]
  }))
  return (
    <SelectField
      label={compact ? '会话剧本' : '剧本'}
      value={value}
      options={options}
      placeholder="选择剧本"
      onChange={onChange}
      disabled={disabled}
      formatSelected={compact ? (option) => `剧本：${option.label}` : undefined}
    />
  )
}
