import { isDeepStrictEqual } from 'node:util'
import JSON5 from 'json5'
import { isDelivery } from '../../shared/reply-voice.js'
import { uuid } from '../core/support.js'
import { speakerNames } from './context.js'

const emotions = new Set([
  'happiness',
  'sadness',
  'anger',
  'surprise',
  'fear',
  'disgust',
  'like',
  'neutral'
])
const nonempty = (value) => typeof value === 'string' && Boolean(value.trim())
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @typedef {{field: string, reason: string, line?: number}} OutputIssue 仅含固定原因与一基行号，供无正文诊断使用。
 * @typedef {{raw: object[], missing: number[]}} TranslationDraft 只在当前生成循环中保存，未通过校验前不发布。
 * @typedef {{issues: OutputIssue[], fixes: OutputIssue[], lines?: object[], draft?: TranslationDraft, preview?: object}} DialogueResult
 */

function issue(field, reason, line) {
  return { field, reason, ...(line && { line }) }
}

function invalid(field, reason) {
  return { issues: [issue(field, reason)], fixes: [] }
}

// 先识别边界再解析，避免把截断的第二句或字符串里的 JSON 当成另一份完整回复。
function extract(text, fixes, truncated) {
  try {
    return JSON.parse(text)
  } catch {
    // 只尝试恢复确定的结构，不替模型补写字符串。
  }
  const stack = []
  let quote = ''
  let start = -1
  let value
  for (let pos = 0; pos < text.length; pos++) {
    const char = text[pos]
    if (quote) {
      if (char === '\\') pos++
      else if (char === quote) quote = ''
      continue
    }
    if (char === '{' || char === '[') {
      if (!stack.length) start = pos
      stack.push(char === '{' ? '}' : ']')
      continue
    }
    if (!stack.length) continue
    if (char === '"' || char === "'") quote = char
    if (char !== '}' && char !== ']') continue
    if (stack.pop() !== char) return null
    if (stack.length) continue
    const candidate = text.slice(start, pos + 1)
    let parsed
    try {
      parsed = JSON5.parse(candidate)
    } catch {
      if (candidate.startsWith('{') || candidate.includes('{')) return null
      continue
    }
    if (value !== undefined) return null
    value = parsed
  }
  if (stack.length) {
    // 仅允许在完整台词对象之后缺少外层 ] 或 }。不补引号、逗号后的下一句或台词本身。
    if (truncated || value !== undefined || quote || !/[}\]]\s*$/u.test(text) || stack.length > 2)
      return null
    try {
      value = JSON5.parse(text.slice(start) + stack.reverse().join(''))
    } catch {
      return null
    }
  }
  if (value !== undefined) fixes.push(issue('JSON', '已提取或修复 JSON'))
  return value
}

function lineArray(value, fixes) {
  if (Array.isArray(value?.lines)) return value.lines
  if (
    Array.isArray(value) ||
    object(value?.lines) ||
    (object(value) && 'text' in value && !('lines' in value))
  ) {
    fixes.push(issue('lines', '已补全台词数组结构'))
    if (Array.isArray(value)) return value
    return [value.lines ?? value]
  }
  return null
}

function performanceFor(character, selection, fixes, index) {
  const result = { motion: 'auto', expression: 'auto' }
  if (character.modelVersion !== 'v3' || selection == null) return result
  if (!object(selection)) {
    fixes.push(issue('performance', '已改用自动演出', index))
    return result
  }
  for (const key of ['motion', 'expression']) {
    const choice = selection[key]
    if (choice == null || choice === 'auto') continue
    const entries =
      key === 'motion' ? character.performances.motions : character.performances.expressions
    if (nonempty(choice) && entries.some((option) => option.id === choice)) result[key] = choice
    else fixes.push(issue('performance.' + key, '已改用自动选择', index))
  }
  return result
}

function validateLines(raw, request, fixes) {
  if (!raw?.length || raw.length > 100) return invalid('lines', '需要包含 1 到 100 条台词的数组')
  const speakers = speakerNames(request.characters)
  const single = request.mode === 'single-character' && speakers.length === 1
  const issues = []
  const missing = []
  const lines = []
  for (const [offset, line] of raw.entries()) {
    const index = offset + 1
    if (!object(line)) {
      issues.push(issue('lines', '每条台词都应为对象', index))
      continue
    }
    let speaker = line.speaker
    if (single && (speaker == null || (typeof speaker === 'string' && !speaker.trim()))) {
      speaker = speakers[0].speaker
      fixes.push(issue('speaker', '已补全唯一署名', index))
    }
    const character = speakers.find((item) => item.speaker === speaker)
    if (!character) issues.push(issue('speaker', '缺少或不符合当前署名', index))
    if (!nonempty(line.text)) issues.push(issue('text', '需要非空台词正文', index))
    let translation = null
    if (request.options.translationLanguage) {
      if (nonempty(line.translation)) translation = line.translation
      else {
        issues.push(issue('translation', '需要非空翻译', index))
        missing.push(index)
      }
    } else if (line.translation != null) fixes.push(issue('translation', '已忽略多余翻译', index))
    if (!character || !nonempty(line.text)) continue
    const emotion = emotions.has(line.emotion) ? line.emotion : 'neutral'
    if (emotion !== line.emotion) fixes.push(issue('emotion', '已使用 neutral', index))
    const delivery = character.deliveries
      ? character.deliveries.some((item) => item.id === line.delivery)
      : isDelivery(line.delivery)
    const style = character.voiceStyles?.some((item) => item.id === line.voiceStyle)
    if (line.delivery != null && !delivery) fixes.push(issue('delivery', '已使用默认语气', index))
    if (line.voiceStyle != null && !style) fixes.push(issue('voiceStyle', '已使用默认声线', index))
    lines.push({
      id: uuid(),
      speakerId: character.id,
      speakerLabel: character.speaker,
      formId: character.formId,
      text: line.text,
      translation,
      emotion,
      ...(delivery && { delivery: line.delivery }),
      ...(style && { voiceStyle: line.voiceStyle }),
      performance: performanceFor(character, line.performance, fixes, index)
    })
  }
  if (!issues.length) return { fixes, issues, lines }
  if (issues.length === missing.length)
    return { fixes, issues, draft: { raw, missing }, preview: lines[0] }
  return { fixes, issues }
}

// 允许模型沿用 lines 协议，但不能借补译之机改写台词或已有字段。
function completeTranslations(output, draft) {
  const { raw, missing } = draft
  if (!object(output)) return null
  if (Array.isArray(output.lines) && !('translations' in output)) {
    const expected = structuredClone(raw)
    for (const index of missing) {
      const translation = output.lines[index - 1]?.translation
      if (!nonempty(translation)) return null
      expected[index - 1].translation = translation
    }
    return isDeepStrictEqual(expected, output.lines) ? expected : null
  }
  if ('lines' in output || !Array.isArray(output.translations)) return null
  const pending = new Set(missing)
  const merged = structuredClone(raw)
  for (const item of output.translations) {
    if (!object(item) || !pending.delete(item.index) || !nonempty(item.translation)) return null
    merged[item.index - 1].translation = item.translation
  }
  return pending.size ? null : merged
}

/**
 * @param {string} text 模型正文。
 * @param {object} request 本轮冻结的角色和语言配置。
 * @param {TranslationDraft|null} [draft] 本次是否仅允许补译。
 * @param {boolean} [truncated] 服务端明确因长度上限而中断时，不能自行闭合缺失的外层括号。
 * @returns {DialogueResult} 整轮校验结果，含安全诊断信息。
 */
export function parseDialogue(text, request, draft = null, truncated = false) {
  const fixes = []
  const output = extract(text, fixes, truncated)
  if (draft) {
    const merged = completeTranslations(output, draft)
    if (!merged) return invalid('translations', '补译编号或内容不完整，或改动了原有台词')
    return validateLines(merged, request, fixes)
  }
  if (!output) return invalid('JSON', '需要唯一完整的台词 JSON，不能截断或同时输出多份')
  return validateLines(lineArray(output, fixes), request, fixes)
}

/**
 * @param {DialogueResult} result 当前校验结果。
 * @param {object} request 角色和翻译要求。
 * @param {TranslationDraft|null} draft 仅在第一次补译时传入。
 * @returns {string} 只引用固定字段和合法选项，避免把错误正文当作控制指令。
 */
export function correctionPrompt(result, request, draft) {
  const language = request.options.translationLanguage === 'Japanese' ? '日文' : '中文'
  if (draft) {
    const translations = draft.missing.map((index) => ({
      index,
      translation: '对应' + language + '翻译'
    }))
    return (
      '上一次回复中，第 ' +
      draft.missing.join('、') +
      ' 条台词缺少' +
      language +
      '翻译（从 1 开始编号）。本次仅补译，不要调用工具，下一轮恢复正常台词格式。只输出如下 JSON，保留编号，用对应翻译替换占位符。' +
      JSON.stringify({ translations })
    )
  }
  const errors = result.issues.map(
    ({ line, field, reason }) => (line ? '第 ' + line + ' 条的 ' : '') + field + ' ' + reason
  )
  if (result.issues.some((item) => item.field === 'speaker'))
    errors.push(
      'speaker 只能使用 ' +
        JSON.stringify(speakerNames(request.characters).map((actor) => actor.speaker))
    )
  if (request.options.translationLanguage)
    errors.push('每条 translation 都需要' + language + '翻译')
  return (
    '上一响应的台词格式有误。' +
    errors.join('。') +
    '。请按最新演出要求重新输出完整的 {"lines":[...]}，保持已有正确内容和顺序，不要重复执行工具。'
  )
}
