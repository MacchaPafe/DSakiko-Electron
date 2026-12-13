import { isDeepStrictEqual as equal } from 'node:util'
import { applyToolSelection, toolGroups } from '../../shared/tool-options.js'
import { copy, failure, requireValue } from '../core/support.js'

const tools = new Map(toolGroups.flatMap(([, items]) => items))

/**
 * 点击目标按明确的开关值处理。只有额外联动了另一端刚改过的工具才重新确认。
 * @param {string[]} current 最新集合。
 * @param {{names:string[], enabled:boolean, expected:string[]}} intent 点击时的选择。
 * @returns {string[]} 合并结果。
 */
export function resolveTools(current, { names, enabled, expected }) {
  requireValue(
    Array.isArray(names) &&
      names.length > 0 &&
      names.every((name) => tools.has(name)) &&
      typeof enabled === 'boolean' &&
      Array.isArray(expected)
  )
  const result = applyToolSelection(current, names, enabled)
  const affected = [...tools.keys()].filter(
    (name) =>
      !names.includes(name) &&
      current.includes(name) !== result.includes(name) &&
      current.includes(name) !== expected.includes(name)
  )
  if (affected.length) {
    const labels = affected.map((name) => '「' + tools.get(name) + '」').join('、')
    const error = failure(
      'tool_conflict',
      '其他设备修改了' + labels + '。继续会一起' + (enabled ? '开启' : '关闭') + labels + '。'
    )
    error.problem.expected = copy(current)
    throw error
  }
  return result
}

/**
 * 小剧场把多组控件放进同一次提交。先处理全部字段，再校验角色和导入参考文件。
 * @param {object} base 打开表单时的值。
 * @param {object} current 队列内最新值。
 * @param {object} draft 表单提交值。
 * @param {Array<{name:string,latest:unknown}>} [reviewed] 用户上次核对过的冲突值。
 * @returns {object} 合并后的补丁，保留其他端独立修改过的字段。
 */
export function mergeTheatre(base, current, draft, reviewed) {
  const conflicts = []
  const changes = copy(draft)
  function field(name, old, latest, value) {
    if (equal(old, value) || equal(latest, value)) return latest
    if (
      !equal(old, latest) &&
      !reviewed?.some((entry) => entry.name === name && equal(entry.latest, latest))
    )
      conflicts.push({ name, latest })
    return value
  }
  if (changes.scenario) {
    const old = base.scenario ?? {}
    const latest = current.scenario ?? {}
    const scenario = changes.scenario
    if ('situation' in scenario)
      scenario.situation = field(
        '情景描述',
        old.situation ?? '',
        latest.situation ?? '',
        scenario.situation
      )
    if ('referenceFiles' in scenario)
      scenario.referenceFiles = field(
        '参考文件',
        old.referenceFiles ?? [],
        latest.referenceFiles ?? [],
        scenario.referenceFiles
      )
    for (const [id, notes] of Object.entries(scenario.characters ?? {})) {
      for (const [key, label] of [
        ['speakingStyle', '说话风格'],
        ['interaction', '互动说明']
      ]) {
        if (key in notes)
          notes[key] = field(
            id + ' · ' + label,
            old.characters?.[id]?.[key] ?? '',
            latest.characters?.[id]?.[key] ?? '',
            notes[key]
          )
      }
    }
  }
  for (const [id, role] of Object.entries(changes.characters ?? {})) {
    if (role.formId === base.characters?.[id]?.formId) delete changes.characters[id]
  }
  if (changes.tools) {
    const original = base.tools?.enabled
    const desired = changes.tools.enabled
    requireValue(Array.isArray(original) && Array.isArray(desired))
    const members = new Set([...original, ...current.tools.enabled, ...desired])
    const selected = [...members].filter((name) =>
      original.includes(name) === desired.includes(name)
        ? current.tools.enabled.includes(name)
        : desired.includes(name)
    )
    // 表单两端分别调整了前置工具和依赖工具，合并后不能留下半套选择。
    if (!equal(applyToolSelection(selected, selected, true), [...selected].sort())) {
      const latest = [...current.tools.enabled].sort()
      if (reviewed?.some((entry) => entry.name === '工具依赖' && equal(entry.latest, latest))) {
        const changed = [...members].filter(
          (name) => original.includes(name) !== desired.includes(name)
        )
        let corrected = current.tools.enabled
        for (const name of changed)
          corrected = applyToolSelection(corrected, [name], desired.includes(name))
        changes.tools.enabled = corrected
      } else conflicts.push({ name: '工具依赖', latest })
    } else changes.tools.enabled = selected
  }
  if (conflicts.length) {
    const error = failure('settings_conflict', '以下设置已变化，本次修改尚未保存。')
    error.problem.conflicts = conflicts
    throw error
  }
  return changes
}
