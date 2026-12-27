import './segmented-tabs.css'
import { Button } from './button.jsx'
import { SelectField } from './SelectField.jsx'

/** @param {object} props 可选项、当前值与选择回调。 @returns {import('react').ReactElement} 按选项数量呈现的人格或角色选择器。 */
export function Choice({
  options,
  value,
  label,
  disabled,
  onChange,
  segmented = false,
  describedBy
}) {
  if (segmented && options.length <= 10) {
    return (
      <div
        className="segmented-tabs settings-segment"
        data-single={options.length === 1 || undefined}
        role="group"
        aria-label={label}
        aria-describedby={describedBy}
      >
        {options.length === 1 ? (
          <strong className="choice-single">{options[0].label}</strong>
        ) : (
          options.map((option) => (
            <button
              type="button"
              key={option.value}
              aria-pressed={option.value === value}
              data-state={option.value === value ? 'active' : 'inactive'}
              disabled={disabled || option.disabled}
              title={option.label}
              onClick={() => onChange(option.value)}
            >
              {option.label}
            </button>
          ))
        )}
      </div>
    )
  }
  if (options.length === 1 || (disabled && !segmented && options.length < 4)) {
    return (
      <strong className="theatre-choice-static">
        {options.find((item) => item.value === value)?.label}
      </strong>
    )
  }
  if (options.length < 4) {
    return (
      <div className="theatre-choice-group" role="group" aria-label={label}>
        {options.map((item) => (
          <Button
            key={item.value}
            variant="ghost"
            type="button"
            size="sm"
            aria-pressed={value === item.value}
            onClick={() => onChange(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
    )
  }
  return (
    <SelectField
      disabled={disabled}
      options={options}
      value={value}
      label={label}
      onChange={onChange}
    />
  )
}
