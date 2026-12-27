import { styleDirectory, withStyles } from '../../shared/voice-directory.js'
import { fingerprint, requireValue } from '../core/support.js'
import {
  configuredVoice,
  replyVoicePreference,
  deliveryNames,
  emotionNames,
  isVoiceStyleKey,
  missingVoiceMaterials,
  setReplyVoice
} from '../../shared/reply-voice.js'

// 旧版单声线包的录音在添加声线后仍归属于原来的基础声线，切换默认声线不改变更新目标。
function packageBase(voice, incoming) {
  if (!incoming || incoming.voiceStyles || !voice?.defaultStyleId) return null
  return voice.voiceStyles?.base
}

export function parts(voice, incoming) {
  const base = packageBase(voice, incoming) ?? voice
  // 添加或删除声线时整体比较。两边都存在时分别保护说明与每条录音。
  const extra = {}
  for (const [id, style] of Object.entries(voice?.voiceStyles ?? {})) {
    extra['info:' + id] = { name: style.name, description: style.description }
    extra['base:' + id] = style.defaultReference
    for (const [key, ref] of Object.entries(style.deliveries ?? {}))
      extra['tone:' + id + ':' + key] = ref
  }
  for (const [key, item] of Object.entries(voice?.deliveryDefinitions ?? {}))
    extra['definition:' + key] = item
  if (voice?.defaultStyleId) extra.defaultStyleId = voice.defaultStyleId
  return {
    gptWeights: voice?.gptWeights,
    sovitsWeights: voice?.sovitsWeights,
    defaultReference: base?.defaultReference,
    ...voice?.emotions,
    ...extra,
    ...Object.fromEntries(
      Object.entries(voice?.voiceStyles ?? {}).map(([key, style]) => ['style:' + key, style])
    ),
    ...Object.fromEntries(
      Object.entries(base?.deliveries ?? {}).map(([key, reference]) => [
        'delivery:' + key,
        reference
      ])
    )
  }
}

/** @param {object} voice 包内形态材料。 @returns {object} 比对基线，仅记录指纹，不持有旧版大文件。 */
export function voiceBaseline(voice) {
  return Object.fromEntries(
    Object.entries(parts(voice))
      .filter(([, v]) => v)
      .map(([k, v]) => [k, fingerprint(v)])
  )
}

const names = {
  defaultStyleId: '默认声线',
  gptWeights: 'GPT 模型',
  sovitsWeights: 'SoVITS 模型',
  defaultReference: '默认参考',
  ...emotionNames,
  ...Object.fromEntries(
    Object.entries(deliveryNames).map(([key, name]) => ['delivery:' + key, name + '语气'])
  )
}

/** @param {object} form 当前形态。 @param {object} incoming 新包材料。 @param {object} baseline 上次包内各项的指纹。 @returns {object[]} 有变化的更新项及默认选择。 */
export function voiceChanges(form, incoming, baseline, assetName = (asset) => asset.id) {
  function describe(material, other) {
    if (!material) return '未配置'
    if (material.id) return assetName(material)
    if (typeof material === 'string') return material
    if (material.name && !material.defaultReference)
      return material.name + ' · ' + material.description
    if (material.defaultReference) {
      const count = Object.keys(material.deliveries ?? {}).length
      const info = [material.name, '默认参考及 ' + count + ' 种语气']
      if (other) {
        const changed = Object.entries(deliveryNames)
          .filter(
            ([tag]) =>
              fingerprint(material.deliveries?.[tag] ?? null) !==
              fingerprint(other.deliveries?.[tag] ?? null)
          )
          .map(([, label]) => label)
        if (fingerprint(material.defaultReference) !== fingerprint(other.defaultReference))
          changed.unshift('默认')
        if (changed.length) info.push('涉及' + changed.join('、'))
      }
      return [...info, material.description].join(' · ')
    }
    return (
      [material.audio && assetName(material.audio), material.text, material.language]
        .filter(Boolean)
        .join(' · ') || '未配置'
    )
  }
  const current = parts(configuredVoice(form), incoming)
  const next = parts(incoming)
  const changes = []
  for (const key of new Set([...Object.keys(next), ...Object.keys(baseline)])) {
    const [kind, id, tag] = key.split(':')
    const existing = next['style:' + id] && current['style:' + id]
    if (kind === 'style' && existing) continue
    if (['info', 'base', 'tone'].includes(kind) && !existing) continue
    const before = fingerprint(current[key] ?? null)
    if (before === fingerprint(next[key] ?? null)) continue
    let modified = baseline[key] ? baseline[key] !== before : Boolean(current[key])
    // 旧版只有整组指纹。没有局部基线时只自动更新原封未动的组。
    if (existing && !baseline['info:' + id] && baseline['style:' + id])
      modified = baseline['style:' + id] !== fingerprint(current['style:' + id])
    const title = existing
      ? current['style:' + id].name +
        ' · ' +
        (deliveryNames[tag] ?? tag ?? (kind === 'base' ? '默认录音' : '说明'))
      : null
    changes.push({
      key,
      label: names[key] ?? title ?? (next[key] ?? current[key])?.name ?? id,
      before,
      modified,
      missing: !current[key],
      removed: !next[key],
      currentMaterial: (title ? title + ' · ' : '') + describe(current[key], next[key]),
      newMaterial: describe(next[key], current[key])
    })
  }
  return changes
}

/** 用户确认后仍逐项检查当前值，下载期间编辑过的材料继续保留。 */
export function applyVoiceChanges(form, incoming, choices, packageId, turbo = false) {
  const materials = structuredClone(configuredVoice(form) ?? { emotions: {} })
  materials.emotions ??= {}
  const originalBase = packageBase(materials, incoming)
  const current = parts(materials, incoming)
  const next = parts(incoming)
  let changed = false
  for (const { key, before } of choices) {
    const [kind, id, tag] = key.split(':')
    const localStyle = ['base', 'info', 'tone'].includes(kind)
    requireValue(
      Object.hasOwn(names, key) ||
        (['style', 'delivery', 'definition', 'base', 'info', 'tone'].includes(kind) &&
          isVoiceStyleKey(id) &&
          (kind !== 'tone' || isVoiceStyleKey(tag)) &&
          (Object.hasOwn(next, key) || Object.hasOwn(current, key))),
      'invalid_voice_selection'
    )
    if (fingerprint(current[key] ?? null) !== before) continue
    let group = materials,
      field = key
    if (Object.hasOwn(emotionNames, key)) group = materials.emotions
    if (kind === 'style') {
      group = materials.voiceStyles ??= {}
      field = id
    }
    if (kind === 'defaultReference' && originalBase) group = originalBase
    if (kind === 'delivery') {
      group = (originalBase ?? materials).deliveries ??= {}
      field = id
    }
    if (kind === 'definition') {
      group = materials.deliveryDefinitions ??= {}
      field = id
    }
    if (localStyle) {
      const style = materials.voiceStyles?.[id]
      if (!style) continue
      if (kind === 'info') {
        if (next[key]) Object.assign(style, next[key])
        changed = true
        continue
      }
      if (kind === 'base') {
        group = style
        field = 'defaultReference'
      }
      if (kind === 'tone') {
        group = style.deliveries ??= {}
        field = tag
      }
    }
    if (next[key]) group[field] = structuredClone(next[key])
    else delete group[field]
    changed = true
  }
  if (!materials.sovitsWeights && (turbo || incoming.sharedSovits))
    materials.sharedSovits = 'v5turbo'
  if (materials.sovitsWeights) delete materials.sharedSovits
  if (
    materials.defaultStyleId &&
    !Object.hasOwn(materials.voiceStyles ?? {}, materials.defaultStyleId)
  )
    delete materials.defaultStyleId
  const { styles, id } = styleDirectory(materials)
  if (materials.defaultStyleId && styles[id]?.defaultReference)
    Object.assign(materials, withStyles(materials, styles, id))
  const enabled =
    replyVoicePreference(form) ?? Boolean(form.voice || (!form.voiceExplicit && changed))
  setReplyVoice(form, materials, enabled && !missingVoiceMaterials(materials).length)
  form.voicePackageId = packageId
  form.voiceBaseline = voiceBaseline(incoming)
}
