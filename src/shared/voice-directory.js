import { deliveryNames, isVoiceStyleKey } from './reply-voice.js'

/** 旧包仅提供语气 ID。新包及用户的说明优先于这里的建议。 */
export const deliveryHints = {
  casual: '普通聊天、自然地讲述事情。',
  upbeat: '轻快地邀请对方或分享好消息。',
  excited: '发现喜欢的东西，迫不及待地分享。',
  comforting: '安慰失落的朋友，让对方安心。',
  quiet: '小声嘀咕、说悄悄话或难以启齿。',
  downcast: '失望、泄气或勉强承认失败。',
  flustered: '被说中心事，急于解释或掩饰尴尬。',
  surprised: '得知出乎意料的事情。',
  annoyed: '抱怨、抗议或被捉弄后有些生气。'
}

export function usableReference(ref) {
  return !!(ref?.audio?.id && ref.text?.trim() && ref.language?.trim())
}

function sameReference(a, b) {
  return (
    !!a?.audio?.id &&
    a.audio.id === b?.audio?.id &&
    a?.text === b?.text &&
    a?.language === b?.language
  )
}

/** 只合并每条录音、文本、语言均相同的旧通用组，不能按声线名猜测。 */
export function styleDirectory(voice) {
  const styles = { ...voice?.voiceStyles }
  let id = voice?.defaultStyleId
  if (id && Object.hasOwn(styles, id)) return { styles, id }
  const base = {
    name: '默认声线',
    description: '通常情况下使用。',
    defaultReference: voice?.defaultReference,
    deliveries: voice?.deliveries ?? {}
  }
  id = Object.keys(styles).find((key) => {
    const style = styles[key]
    return (
      sameReference(style.defaultReference, base.defaultReference) &&
      Object.keys(style.deliveries ?? {}).length === Object.keys(base.deliveries).length &&
      Object.entries(base.deliveries).every(([tag, ref]) =>
        sameReference(ref, style.deliveries?.[tag])
      )
    )
  })
  if (!id) {
    id = 'base'
    while (Object.hasOwn(styles, id)) id += '_'
    styles[id] = base
  }
  return { styles, id }
}

/** 兼容旧安装器读取顶层默认材料。编辑、试听和合成均以命名声线为准。 */
export function withStyles(voice, styles, id) {
  const base = styles[id]
  return {
    ...voice,
    voiceStyles: styles,
    defaultStyleId: id,
    defaultReference: base.defaultReference,
    deliveries: base.deliveries ?? {}
  }
}

export function deliveryDirectory(voice) {
  const entries = { ...voice?.deliveryDefinitions }
  for (const group of [voice, ...Object.values(voice?.voiceStyles ?? {})]) {
    for (const key of Object.keys(group?.deliveries ?? {})) {
      if (!isVoiceStyleKey(key) || Object.hasOwn(entries, key)) continue
      entries[key] = { name: deliveryNames[key] ?? key, description: deliveryHints[key] ?? '' }
    }
  }
  return entries
}

/** 模型只接收文字与适用范围，不包含录音路径、文本、版本和开关。 */
export function speakingOptions(voice) {
  const { styles } = styleDirectory(voice)
  const available = Object.keys(styles)
    .filter((key) => isVoiceStyleKey(key) && usableReference(styles[key]?.defaultReference))
    .sort()
  const entries = deliveryDirectory(voice)
  const deliveries = []
  for (const key of Object.keys(entries).sort()) {
    if (!isVoiceStyleKey(key) || key === 'default') continue
    const applicable = available.filter((id) => usableReference(styles[id].deliveries?.[key]))
    if (!applicable.length) continue
    const { name, description } = entries[key]
    deliveries.push({
      id: key,
      name,
      description,
      ...(applicable.length < available.length && { styles: applicable })
    })
  }
  return {
    deliveries,
    voiceStyles:
      available.length > 1
        ? available.map((id) => ({
            id,
            name: styles[id].name,
            description: styles[id].description
          }))
        : []
  }
}
