import { dialogueMarkdown } from '../../shared/dialogue-markdown.js'

const liveOrdinals = new Map([
  ['1st', 'ファースト'],
  ['2nd', 'セカンド'],
  ['3rd', 'サード'],
  ['4th', 'フォース'],
  ['5th', 'フィフス'],
  ['6th', 'シックス'],
  ['7th', 'セブンス'],
  ['8th', 'エイス'],
  ['9th', 'ナインス'],
  ['10th', 'テンス']
])

// 日英混合前端会把序数拆成日语数字和英语后缀。只处理完整演出名，保留普通英文动词。
function japaneseReadings(text) {
  return text
    .replace(
      /(?<![a-z0-9_])(\d{1,2}(?:st|nd|rd|th))\s*(?:live|ライブ)(?![a-z0-9_])/gi,
      (match, ordinal) => {
        const reading = liveOrdinals.get(ordinal.toLowerCase())
        return reading ? reading + 'ライブ' : match
      }
    )
    .replace(/(?<![a-z0-9_])mygo(?![a-z0-9_])(?:[!！]{5})?/gi, 'マイゴ')
    .replace(/(?<![a-z0-9_])youtube(?![a-z0-9_])/gi, 'ユーチューブ')
    .replace(
      /(?<=[ぁ-ヿ一-鿿])live(?![a-z0-9_])|(?<![a-z0-9_])live(?=[ぁ-ヿ一-鿿])|^live$/gi,
      'ライブ'
    )
}

/** @param {string} text 存档或新收到的角色台词。 @returns {string} 可朗读原稿。 */
export function spokenText(text) {
  return dialogueMarkdown(text).speech
}

/** @param {string} text 可朗读原稿。
 * @param {Array<{text: string, reading: string}>} overrides 按声明顺序应用的读音。
 * @param {string} [language] 引擎的目标语言代码。
 * @returns {string} 实际送给语音引擎的文本。
 */
export function applyPronunciation(text, overrides = [], language = '') {
  const japanese = language === 'ja' || language === 'all_ja'
  for (const { text: source, reading } of overrides) {
    if (!source) continue
    text = text.replaceAll(source, (match, index, original) => {
      // 指定 1st LIVE 的读音也不能改到 21st LIVE。
      if (japanese && /^\w/.test(source) && /\w/.test(original[index - 1] ?? '')) return match
      if (japanese && /\w$/.test(source) && /\w/.test(original[index + source.length] ?? ''))
        return match
      return reading
    })
  }
  if (japanese) text = japaneseReadings(text)
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}
