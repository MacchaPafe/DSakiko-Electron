import { fingerprint, requireValue } from '../core/support.js'
import {
  configuredVoice,
  deliveryNames,
  emotionNames,
  isVoiceStyleKey,
  missingVoiceMaterials,
  setReplyVoice
} from '../../shared/reply-voice.js'

export function parts(voice) {
  return {
    gptWeights: voice?.gptWeights,
    sovitsWeights: voice?.sovitsWeights,
    defaultReference: voice?.defaultReference,
    ...voice?.emotions,
    // 声线说明、默认音频和逐语气材料配套更新，避免只更新说明后指向旧录音。
    ...Object.fromEntries(
      Object.entries(voice?.voiceStyles ?? {}).map(([key, style]) => ['style:' + key, style])
    ),
    ...Object.fromEntries(
      Object.entries(voice?.deliveries ?? {}).map(([key, reference]) => [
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
  const current = parts(configuredVoice(form))
  const next = parts(incoming)
  const changes = []
  for (const key of new Set([...Object.keys(next), ...Object.keys(baseline)])) {
    const before = fingerprint(current[key] ?? null)
    if (before === fingerprint(next[key] ?? null)) continue
    const modified = baseline[key] ? baseline[key] !== before : Boolean(current[key])
    changes.push({
      key,
      label: names[key] ?? '声线 · ' + (next[key] ?? current[key])?.name,
      before,
      modified,
      missing: !current[key],
      removed: !next[key],
      currentMaterial: describe(current[key], next[key]),
      newMaterial: describe(next[key], current[key])
    })
  }
  return changes
}

/** 用户确认后仍逐项检查当前值，下载期间编辑过的材料继续保留。 */
export function applyVoiceChanges(form, incoming, choices, packageId, turbo = false) {
  const materials = structuredClone(configuredVoice(form) ?? { emotions: {} })
  materials.emotions ??= {}
  const current = parts(materials)
  const next = parts(incoming)
  let changed = false
  for (const { key, before } of choices) {
    const styleKey =
      typeof key === 'string' && key.startsWith('style:') && key.slice('style:'.length)
    requireValue(
      Object.hasOwn(names, key) ||
        (isVoiceStyleKey(styleKey) && (Object.hasOwn(next, key) || Object.hasOwn(current, key))),
      'invalid_voice_selection'
    )
    if (fingerprint(current[key] ?? null) !== before) continue
    let group = materials
    let field = key
    if (Object.hasOwn(emotionNames, key)) group = materials.emotions
    if (styleKey) {
      materials.voiceStyles ??= {}
      group = materials.voiceStyles
      field = styleKey
    }
    if (key.startsWith('delivery:')) {
      materials.deliveries ??= {}
      group = materials.deliveries
      field = key.slice('delivery:'.length)
    }
    if (next[key]) group[field] = structuredClone(next[key])
    else delete group[field]
    changed = true
  }
  if (!materials.sovitsWeights && (turbo || incoming.sharedSovits))
    materials.sharedSovits = 'v5turbo'
  if (materials.sovitsWeights) delete materials.sharedSovits
  const enabled = form.replyVoiceEnabled ?? Boolean(form.voice || (!form.voiceExplicit && changed))
  setReplyVoice(form, materials, enabled && !missingVoiceMaterials(materials).length)
  form.voicePackageId = packageId
  form.voiceBaseline = voiceBaseline(incoming)
}
