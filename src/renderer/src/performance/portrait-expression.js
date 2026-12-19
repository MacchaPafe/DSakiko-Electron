// 热更新时旧舞台可能仍在绘制，缓存版本必须跟随实际生成图片的渲染器。
export const portraitVersion = 'portrait-v8'

// 优先保留浅笑的眉形与腮红，眼睛和嘴角由离屏实例在取帧时微调。
const PORTRAIT_EXPRESSION_PRIORITY = [
  'exp_smile01',
  'exp_smile02',
  'exp_smile03',
  'exp_bsmile01',
  'exp_kime01',
  'exp_shy01'
]
const PORTRAIT_STATE_EXPRESSION_PATTERN =
  /(?:^|[_-])(mask|state|item|prop)(?:[_-]|\d|$)|mask[_-]?(?:on|off)/i
const PORTRAIT_SMILE_PATTERNS = [/smile|微笑|笑颜/i, /happy|joy|kime|wink|laugh|fun|开心|高兴/i]
const PORTRAIT_NEGATIVE_PATTERN = /sad|cry|angry|upset|fear|pale|dispair|hatred|sneer|dark/i

/**
 * 从模型配置中自动挑选适合侧栏肖像的微笑类表情，排除可能改动面具等状态的表情。
 * @param {object | null | undefined} json Live2D 模型 JSON（兼容 V2 与 V3）。
 * @returns {string | null} 选中的表情名称；没有合适候选时返回 null。
 */
export function selectPortraitExpression(json) {
  const rawList = json?.FileReferences?.Expressions ?? json?.expressions
  if (!Array.isArray(rawList) || !rawList.length) return null
  const candidates = []
  for (const entry of rawList) {
    const id = entry?.Name ?? entry?.name
    const file = entry?.File ?? entry?.file ?? ''
    if (typeof id !== 'string' || !id) continue
    const combined = `${id} ${file}`
    if (PORTRAIT_STATE_EXPRESSION_PATTERN.test(combined)) continue
    candidates.push({ id, lowerId: id.toLowerCase(), combined })
  }
  if (!candidates.length) return null
  for (const preferred of PORTRAIT_EXPRESSION_PRIORITY) {
    const matched = candidates.find((item) => item.lowerId === preferred)
    if (matched) return matched.id
  }
  for (const pattern of PORTRAIT_SMILE_PATTERNS) {
    const matched = candidates.find(
      (item) => pattern.test(item.combined) && !PORTRAIT_NEGATIVE_PATTERN.test(item.combined)
    )
    if (matched) return matched.id
  }
  return null
}
