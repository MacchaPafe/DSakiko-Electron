import { configuredVoice, missingVoiceMaterials } from '../../shared/reply-voice.js'
import { fingerprint, requireValue } from '../core/support.js'
import { extractAssetReferences } from '../resources/references.js'
import { voiceDefinition } from './voice-reuse.js'
import { parts, applyVoiceChanges } from './voice-update.js'
import { recommendsTurbo } from './turbo-recommendation.js'
import { inspectSovits } from './gsv-components.js'
import { modelGroup } from './voice-models.js'

/** 版本指纹始终指向完整发布清单，不随个人选取的材料改变。 */
export function componentContentId(component) {
  return fingerprint(
    component.files
      .map(({ path, sha256 }) => [path, sha256])
      .sort((a, b) => a[0].localeCompare(b[0]))
  )
}

/** 首次引导只对已确认的推荐包改变默认依赖。用户明确选择旧架构时沿用旧方案。 */
export function configureVoices(components, installed, options) {
  for (const item of components ?? []) {
    if (item.kind !== 'voice' || !item.requires?.includes('gsv.v2ProPlus')) continue
    const record = installed[item.id]
    const contentId = componentContentId(item)
    if (
      !recommendsTurbo({
        id: item.id,
        contentId,
        voiceDefinition: record?.contentId === contentId ? record.voiceDefinition : null
      })
    )
      continue
    const selected = options.selection ?? []
    const legacy = selected.includes('gsv.v2ProPlus') && !selected.includes('gsv.v5turbo')
    const turbo =
      selected.includes('gsv.v5turbo') ||
      (!legacy && (installed['gsv.v5turbo'] || (!installed['gsv.v2ProPlus'] && !record)))
    if (!turbo && !(record?.turboOnly && !installed['gsv.v2ProPlus'])) continue
    item.requires = ['gsv.v5turbo']
    if (!options.managed && !selected.includes('gsv.v2ProPlus')) {
      item.contentId = contentId
      item.partial = true
      item.turboOnly = true
      item.files = item.files.filter((file) => !file.path.endsWith('.pth'))
    }
  }
}

/** 按照声线、语气、默认录音等整组材料挑出需要的文件。占位引用只用于计算，不可写进角色。 */
export async function selectedVoiceFiles(setup, component, selection, record) {
  const role = await setup.voiceTarget(component.characterId)
  const id = componentContentId(component)
  requireValue(
    role && role.id === selection.characterId && id === selection.contentId,
    'revision_conflict',
    '角色或语音包已变化，请重新核对。'
  )
  const metadata =
    (record?.contentId === id && record.packageMetadata) ||
    (await setup.voiceReuse.definition(component, record))
  const virtual = Object.fromEntries(component.files.map((file) => [file.path, { id: file.path }]))
  const incoming = voiceDefinition(component, virtual, metadata)
  const defaultTurbo = selection.mode === 'v5turbo'
  requireValue(
    ['original', 'v5turbo'].includes(selection.mode) &&
      (!defaultTurbo ||
        recommendsTurbo({ id: component.id, contentId: id, voiceDefinition: incoming }) ||
        incoming.architecture === 'v5turbo'),
    'invalid_voice_selection'
  )
  const keep = new Set()
  const dependencies = new Set()

  const forms = new Set()
  for (const choice of selection.forms) {
    const mode = choice.mode ?? selection.mode
    const turbo = mode === 'v5turbo'
    requireValue(
      ['original', 'v5turbo'].includes(mode) &&
        (!turbo ||
          defaultTurbo ||
          recommendsTurbo({ id: component.id, contentId: id, voiceDefinition: incoming })),
      'invalid_voice_selection'
    )
    if (turbo) dependencies.add('gsv.v5turbo')
    const form = role.forms.find((f) => f.id === choice.id)
    const next = incoming.forms[choice.id] ?? incoming.forms.default
    requireValue(form && next && !forms.has(form.id), 'form_missing')
    forms.add(form.id)
    const materials = parts(next)
    const current = parts(configuredVoice(form), next)
    for (const item of choice.items) {
      const old = current[item.key]
      requireValue(
        item.before === fingerprint(old ?? null),
        'revision_conflict',
        '语音材料已变化，请重新核对。'
      )
      for (const ref of extractAssetReferences(materials[item.key])) keep.add(ref.id)
    }
    const draft = structuredClone(form)
    applyVoiceChanges(draft, next, choice.items, component.id, turbo)
    const voice = configuredVoice(draft)
    const missing = missingVoiceMaterials(voice)
    for (const ref of [voice.gptWeights, voice.defaultReference?.audio]) {
      if (ref && !keep.has(ref.id)) await setup.assets.localPath(ref)
    }
    if (!turbo && !voice.sovitsWeights && !missing.includes('SoVITS 模型'))
      missing.push('SoVITS 模型')
    requireValue(!missing.length, 'invalid_voice_selection', '请补齐' + missing.join('、') + '。')
    const newSovits = choice.items.some((i) => i.key === 'sovitsWeights')
    if (!turbo || newSovits) {
      let version = incoming.architecture
      if (!newSovits) {
        const file = await setup.assets.localPath(voice.sovitsWeights)
        version = (await inspectSovits(file))?.architecture ?? version
      }
      if (['v1', 'v2'].includes(version)) dependencies.add('gsv')
      else dependencies.add('gsv.' + modelGroup(version))
    }
  }
  requireValue(forms.size, 'invalid_voice_selection')
  const matched = await setup.voiceReuse.matchingFiles(
    component,
    role.forms.map(configuredVoice),
    record?.refs
  )
  component.targetCharacterId = role.id
  component.contentId = id
  component.requires = [...dependencies]
  component.partial = true
  component.turboOnly =
    dependencies.has('gsv.v5turbo') &&
    !keep.has(component.characterId + '/' + metadata.weights.sovits)
  component.packageMetadata = metadata
  component.reused = matched
  component.files = component.files.filter((file) => keep.has(file.path) && !matched[file.path])
  return component
}
