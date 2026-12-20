/**
 * @typedef {{text:string, reading:string, characterId?:string, disabled?:boolean}} ReadingRule
 * 未指定本地角色时用于所有日语台词。禁用仅遮蔽当前层的同名内置规则。
 */
const general = {
  椎名立希: 'しいなたき',
  立希: 'たき',
  高松燈: 'たかまつともり',
  高松灯: 'たかまつともり',
  燈: 'ともり',
  長崎爽世: 'ながさきそよ',
  長崎素世: 'ながさきそよ',
  長崎そよ: 'ながさきそよ',
  爽世: 'そよ',
  素世: 'そよ',
  千早愛音: 'ちはやあのん',
  愛音: 'あのん',
  千早爱音: 'ちはやあのん',
  爱音: 'あのん',
  要楽奈: 'かなめらーな',
  楽奈: 'らーな',
  春日影: 'はるひかげ',
  豊川祥子: 'とがわさきこ',
  祥子: 'さきこ',
  三角初華: 'みすみういか',
  初華: 'ういか',
  若葉睦: 'わかばむつみ',
  八幡海鈴: 'やはたうみり',
  海鈴: 'うみり',
  祐天寺若麦: 'ゆうてんじにゃむ',
  若麦: 'にゃむ',
  戸山香澄: 'とやまかすみ',
  香澄: 'かすみ',
  市ヶ谷有咲: 'いちがやありさ',
  有咲: 'ありさ',
  牛込りみ: 'うしごめりみ',
  山吹沙綾: 'やまぶきさあや',
  沙綾: 'さあや',
  花園たえ: 'はなぞのたえ',
  六花: 'ろっか',
  Doloris: 'ドロリス',
  Mortis: 'モーティス',
  Timoris: 'ティモリス',
  Amoris: 'アモーリス',
  Oblivionis: 'オブリビオニス',
  RiNG: 'リング',
  Afterglow: 'アフターグロウ',
  'Pastel*Palettes': 'パステルパレット',
  "Poppin'Party": 'ポッピンパーティー',
  Roselia: 'ロゼリア',
  'RAISE A SUILEN': 'レイズアスイレン',
  Morfonica: 'モルフォニカ',
  休もっか: 'やすもっか',
  MyGO: 'マイゴ',
  YouTube: 'ユーチューブ',
  LIVE: 'ライブ'
}
const calls = {
  anon: { 立希: 'りっきー', 燈: 'ともりん', 爽世: 'そよりん', 素世: 'そよりん' }
}
const ordinals = [
  'ファースト',
  'セカンド',
  'サード',
  'フォース',
  'フィフス',
  'シックス',
  'セブンス',
  'エイス',
  'ナインス',
  'テンス'
]
for (const [i, reading] of ordinals.entries()) {
  const suffix = ['st', 'nd', 'rd'][i] ?? 'th'
  general[i + 1 + suffix + ' LIVE'] = reading + 'ライブ'
}

/** @param {ReadingRule[]} rules 用户设置。 @returns {boolean} 拒绝重复键、空白和未知字段。 */
export function validReadings(rules) {
  if (!Array.isArray(rules) || rules.length > 1000) return false
  const seen = new Set()
  return rules.every((rule) => {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Object.keys(rule).some((k) => !['text', 'reading', 'characterId', 'disabled'].includes(k))
    )
      return false
    if (rule.disabled !== undefined && typeof rule.disabled !== 'boolean') return false
    if (
      rule.characterId !== undefined &&
      (typeof rule.characterId !== 'string' ||
        !rule.characterId.trim() ||
        rule.characterId.length > 100)
    )
      return false
    for (const s of [rule.text, rule.reading]) {
      if (typeof s !== 'string' || !s || s.trim() !== s || s.length > 100 || /[\r\n]/.test(s))
        return false
    }
    const key = JSON.stringify([rule.characterId, rule.text])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** @param {ReadingRule[]} rules 本地覆盖。 @param {{id:string,bangDreamId?:string}|null} speaker 空值选择全局表。 @returns {object[]} 含内置来源和本地修改标记的编辑行。 */
export function readingRows(rules = [], speaker = null) {
  const builtins = speaker ? (calls[speaker.bangDreamId] ?? {}) : general
  const rows = new Map(
    Object.entries(builtins).map(([text, reading]) => [text, { text, reading, builtin: true }])
  )
  for (const rule of rules) {
    if (rule.characterId === speaker?.id)
      rows.set(rule.text, { ...rows.get(rule.text), ...rule, custom: true })
  }
  return [...rows.values()]
}

// 演出名保留大小写、空白和标点变体。候选仍与用户的精确写法按原文跨度竞争。
function performanceNames(text) {
  const matches = new Map()
  const pattern =
    /(?<!\w)(\d{1,2}(?:st|nd|rd|th))\s*(?:live|ライブ)(?!\w)|(?<!\w)mygo(?!\w)(?:[!！]{5})?|(?<!\w)youtube(?!\w)|(?<=[ぁ-ヿ一-鿿])live(?!\w)|(?<!\w)live(?=[ぁ-ヿ一-鿿])|^live$/gi
  for (const match of text.matchAll(pattern)) {
    const names = { mygo: 'MyGO', youtube: 'YouTube', live: 'LIVE' }
    const key = match[1]
      ? match[1].toLowerCase() + ' LIVE'
      : names[match[0].toLowerCase().replace(/[!！]/g, '')]
    matches.set(match.index, { key, length: match[0].length })
  }
  return matches
}

/**
 * 只扫描原文一次，长词优先，同长度依次取台词、角色和通用规则。
 * @param {string} text 可朗读原文。 @param {ReadingRule[]} overrides 台词指定的读音。
 * @param {string} language 语音语言。 @param {ReadingRule[]} rules 设置快照。
 * @param {object|null} speaker 说话角色。 @returns {string} 送入语音引擎的文本。
 */
export function applyPronunciation(
  text,
  overrides = [],
  language = '',
  rules = [],
  speaker = null
) {
  const japanese = ['ja', 'all_ja', 'Japanese'].includes(language)
  const rows = [...overrides]
  if (japanese) {
    if (speaker) rows.push(...readingRows(rules, speaker))
    rows.push(...readingRows(rules))
  }
  const byFirst = new Map()
  const special = new Map()
  for (const row of rows) {
    if (row.disabled || !row.text) continue
    if (!byFirst.has(row.text[0])) byFirst.set(row.text[0], [])
    byFirst.get(row.text[0]).push(row)
    if (!special.has(row.text)) special.set(row.text, row)
  }
  const names = japanese ? performanceNames(text) : new Map()
  let result = ''
  for (let i = 0; i < text.length;) {
    const variant = names.get(i)
    let length = 0
    let reading = ''
    for (const row of byFirst.get(text[i]) ?? []) {
      const source = row.text
      if (source.length <= length || !text.startsWith(source, i)) continue
      if (japanese && /^\w/.test(source) && /\w/.test(text[i - 1] ?? '')) continue
      if (japanese && /\w$/.test(source) && /\w/.test(text[i + source.length] ?? '')) continue
      if (row.builtin && source === 'LIVE' && variant?.key !== 'LIVE') continue
      length = source.length
      reading = row.reading
    }
    if (variant && variant.length > length && special.has(variant.key)) {
      length = variant.length
      reading = special.get(variant.key).reading
    }
    result += length ? reading : text[i]
    i += length || 1
  }
  return /[\p{L}\p{N}]/u.test(result) ? result : ''
}
