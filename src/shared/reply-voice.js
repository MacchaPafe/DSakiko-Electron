/** 每种情绪的一条参考录音与文本、语言构成不可拆开的更新单位。 */
export const emotionNames = {
  happiness: '高兴',
  sadness: '悲伤',
  anger: '愤怒',
  surprise: '惊讶',
  fear: '恐惧',
  disgust: '厌恶',
  like: '喜欢'
}

/** 语气独立于表情使用的情绪。未识别的模型输出不参与索引。 */
export const deliveryNames = {
  casual: '日常',
  upbeat: '轻快',
  excited: '兴奋',
  comforting: '安抚',
  quiet: '低声',
  downcast: '低落',
  flustered: '慌张',
  surprised: '惊讶',
  annoyed: '不满'
}

/** @param {unknown} value 模型或存档中的可选语气。 @returns {boolean} 是否属于支持的语气。 */
export function isDelivery(value) {
  return typeof value === 'string' && Object.hasOwn(deliveryNames, value)
}

/** @param {unknown} key 台词或语音包中的声线标识。 @returns {boolean} 是否允许用作形态内的键。 */
export function isVoiceStyleKey(key) {
  return (
    typeof key === 'string' &&
    /^[a-z][a-zA-Z0-9_-]{0,47}$/.test(key) &&
    !Object.hasOwn(Object.prototype, key)
  )
}

/** @param {object|null} voice 当前形态的语音。 @returns {object[]} 只给模型声线标识与选择说明，省略所有素材。 */
export function voiceStyleOptions(voice) {
  return Object.entries(voice?.voiceStyles ?? {})
    .filter(
      ([id, style]) =>
        isVoiceStyleKey(id) &&
        typeof style?.name === 'string' &&
        typeof style.description === 'string'
    )
    .map(([id, { name, description }]) => ({ id, name, description }))
}

/** @param {object|null} voice 形态已填写的材料。 @returns {string[]} 启用回复语音前仍缺少的项目。 */
export function missingVoiceMaterials(voice) {
  const missing = []
  if (!voice?.gptWeights) missing.push('GPT 模型')
  if (!voice?.sovitsWeights && voice?.sharedSovits !== 'v5turbo') missing.push('SoVITS 模型')
  function inspect(reference, label) {
    if (!reference?.audio) missing.push(label + '录音')
    if (!reference?.text?.trim()) missing.push(label + '文本')
    if (!reference?.language?.trim()) missing.push(label + '语言')
  }
  inspect(voice?.defaultReference, '默认参考')
  for (const [emotion, reference] of Object.entries(voice?.emotions ?? {}))
    inspect(reference, (emotionNames[emotion] ?? emotion) + '参考')
  for (const [key, reference] of Object.entries(voice?.deliveries ?? {}))
    inspect(reference, (deliveryNames[key] ?? key) + '语气参考')
  for (const [key, style] of Object.entries(voice?.voiceStyles ?? {})) {
    if (!isVoiceStyleKey(key) || !style?.name?.trim() || !style.description?.trim())
      missing.push('声线名称与说明')
    inspect(style?.defaultReference, style?.name + '默认参考')
    for (const [tag, ref] of Object.entries(style?.deliveries ?? {}))
      inspect(ref, style.name + (deliveryNames[tag] ?? tag) + '参考')
  }
  return missing
}

/** @param {object} form 形态。 @returns {object|null} 包含未启用或部分填写的材料。 */
export function configuredVoice(form) {
  return form.voice ?? form.inactiveVoice ?? null
}

/** @param {object} form 形态草稿。 @param {object|null} materials 完整或部分材料。 @param {boolean} enabled 是否启用。 */
export function setReplyVoice(form, materials, enabled) {
  form.voice = enabled ? materials : null
  if (!enabled && materials) form.inactiveVoice = materials
  else delete form.inactiveVoice
  form.replyVoiceEnabled = enabled
  form.voiceExplicit = true
}

/**
 * 判断形态是否已配置任何语音模型、参考音频或语音包绑定。
 * @param {object|null} form 形态对象。
 * @returns {boolean} 存在任一语音材料或绑定时返回 true。
 */
export function hasAnyVoiceMaterials(form) {
  if (!form) return false
  if (form.voicePackageId) return true
  const voice = configuredVoice(form)
  if (!voice) return false
  if (voice.gptWeights || voice.sovitsWeights) return true
  if (Object.keys(voice.voiceStyles ?? {}).length) return true
  if (voice.defaultReference?.audio) return true
  return [voice.emotions, voice.deliveries].some((group) =>
    Object.values(group ?? {}).some((ref) => Boolean(ref?.audio))
  )
}

/**
 * 清空形态的全部回复语音材料与语音包绑定，便于随后回收未引用的模型文件。
 * @param {object} form 形态草稿。
 */
export function clearReplyVoice(form) {
  form.voice = null
  delete form.inactiveVoice
  delete form.voicePackageId
  delete form.voiceBaseline
  form.replyVoiceEnabled = false
  form.voiceExplicit = true
}
