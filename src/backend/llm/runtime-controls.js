import { deliveryNames } from '../../shared/reply-voice.js'
import { fingerprint } from '../core/support.js'
import { speakerNames } from './context.js'
import { restoreReplay, turnFingerprint } from './replay.js'

const languageNames = { Japanese: '日语', Chinese: '中文' }

const labels = {
  mode: '对话模式',
  cast: '参与角色与自称',
  tools: '工具权限',
  workspace: '工作文件',
  format: '台词格式',
  speakers: '台词署名',
  language: '回复语言',
  translation: '翻译',
  performance: '演出字段规则',
  example: '输出示例'
}

/** 按实际提示文本比较配置，模板、署名或工具联动规则变化也会触发更新。 */
export function controlSections(templates, request) {
  const characters = speakerNames(request.characters)
  const { language, translationLanguage } = request.options
  const greeting = { Japanese: 'また会えて嬉しい。', Chinese: '很高兴又见到你。' }
  const lines = characters.map((character) => ({
    speaker: character.speaker,
    text: greeting[language] ?? greeting.Chinese,
    ...(translationLanguage && { translation: greeting[translationLanguage] ?? greeting.Chinese }),
    emotion: 'happiness',
    delivery: 'upbeat',
    ...(character.voiceStyles?.length && { voiceStyle: character.voiceStyles[0].id }),
    ...(character.modelVersion === 'v3' && { performance: { motion: 'auto', expression: 'auto' } })
  }))
  const context = {
    mode: request.mode,
    characters,
    styleSpeakers: characters.filter((item) => item.voiceStyles?.length),
    performanceSpeakers: characters
      .filter((item) => item.modelVersion === 'v3')
      .map((item) => item.speaker),
    language,
    translationLanguage,
    languageName: languageNames[language],
    translationLanguageName: languageNames[translationLanguage],
    deliveryOptions: Object.entries(deliveryNames)
      .map(([key, name]) => key + '（' + name + '）')
      .join('、'),
    example: JSON.stringify({ lines }),
    workspace: request.workspaceFiles,
    allowedTools: [
      ...request.tools.map((tool) => tool.name),
      ...(request.deepseek?.native ?? []),
      ...(request.chatgptWebSearch ? ['web_search'] : [])
    ].sort()
  }
  const sections = []
  function add(section, character, index) {
    const key = character ? 'catalog:' + index : section
    const text = templates.render('runtime-controls.njk', { ...context, section, character }).trim()
    sections.push({ key, text, digest: fingerprint(text) })
  }
  add('mode')
  add('cast')
  characters.forEach((character, index) => add('catalog', character, index))
  for (const section of [
    'tools',
    'workspace',
    'format',
    'speakers',
    'language',
    'translation',
    'performance',
    'example'
  ])
    add(section)
  return sections
}

/** 只保存实际发出的项。历史裁短后可据此区分仍可见的配置与已经消失的配置。 */
export function sentDigests(sections) {
  return Object.fromEntries(sections.map(({ key, digest }) => [key, digest]))
}

function hasControlInput(turn) {
  return Boolean(turn.scenario || turn.messages.some((message) => message.kind === 'user'))
}

function replayedDigests(request) {
  const history = request.history ?? []
  let current = {}
  // 最近一次完整发送已覆盖其前的所有配置，无需重放更早的差分。
  const start = Math.max(
    0,
    history.findLastIndex((turn) => turn.runtimeControls?.mode === 'full' && hasControlInput(turn))
  )
  let previousContext =
    history.slice(0, start).findLast((turn) => turn.characterContext)?.characterContext ?? null
  for (let index = start; index < history.length; index++) {
    const turn = history[index]
    const snapshot = turn.runtimeControls
    previousContext = turn.characterContext ?? previousContext
    if (!hasControlInput(turn)) continue
    if (!snapshot?.sent) {
      // 旧输入可能携带另一套生成规则，首次续聊重新建立完整配置。
      current = {}
      continue
    }
    Object.assign(current, snapshot.sent)
    for (const message of turn.messages) {
      if (
        message.kind !== 'assistant' ||
        !message.protocol?.performanceControls ||
        !message.protocol.promptAdditions?.length
      )
        continue
      // 与 messages() 采用同一回放条件，切换来源或编辑后被过滤的轮内更新不能参与继承。
      const context = turnFingerprint(
        history.slice(0, index),
        previousContext,
        turn.messages.find((item) => item.kind === 'user') ?? null,
        snapshot
      )
      if (restoreReplay(message, request.connection, context) !== null)
        Object.assign(current, message.protocol.performanceControls)
    }
  }
  return current
}

function fullReason(request) {
  if (request.controlsHistoryTrimmed) return '历史裁剪后配置不全'
  const history = request.history ?? []
  if (history.some((turn) => turn.messages.some((message) => message.kind === 'abstract')))
    return '历史摘要后配置不全'
  if (!history.length) return '首次生成'
  if (!history.at(-1).runtimeControls?.sent) return '旧记录首次续聊'
  return '可见历史中的配置不全'
}

/** 根据模型可见的历史冻结本轮实际发送的控制块，当轮材料不参与继承。 */
export function prepareRuntimeControls(templates, request) {
  const baseline = replayedDigests(request)
  const sections = controlSections(templates, request)
  const full = Object.keys(labels).some((key) => !baseline[key])
  const sent = full ? sections : sections.filter(({ key, digest }) => baseline[key] !== digest)
  const texts = []
  if (sent.length)
    texts.push('[runtime_controls]', ...sent.map((item) => item.text), '[/runtime_controls]')
  const temporary = [...(request.supplementalContext ?? [])]
  if (request.scenario && request.mode === 'scripted-dialogue')
    temporary.unshift(
      templates
        .render('scenario.njk', {
          scenario: request.scenario,
          characters: speakerNames(request.characters)
        })
        .trim()
    )
  if (temporary.length) texts.push('[turn_context]', ...temporary, '[/turn_context]')
  return {
    text: texts.join('\n'),
    placement: request.deepseek && request.input ? 'input' : 'separate',
    mode: full ? 'full' : sent.length ? 'partial' : 'inherit',
    ...(full && { reason: fullReason(request) }),
    sent: sentDigests(sent)
  }
}

/** 只暴露配置项名称和发送原因，概览导出无需携带控制正文。 */
export function describeControls(snapshot, performanceControls) {
  const fields = (sent) =>
    Object.keys(sent ?? {}).map(
      (key) => labels[key] ?? '动作表情目录（角色 ' + (Number(key.slice(8)) + 1) + '）'
    )
  return {
    mode: { full: '完整发送', partial: '部分更新', inherit: '沿用' }[snapshot.mode],
    fields: fields(snapshot.sent),
    ...(snapshot.reason && { reason: snapshot.reason }),
    ...(performanceControls && { performanceUpdate: fields(performanceControls) })
  }
}
