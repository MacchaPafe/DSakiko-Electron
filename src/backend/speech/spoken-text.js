import { dialogueMarkdown } from '../../shared/dialogue-markdown.js'

export { applyPronunciation } from '../../shared/japanese-readings.js'

/** @param {string} text 存档或新收到的角色台词。 @returns {string} 可朗读原稿。 */
export function spokenText(text) {
  return dialogueMarkdown(text).speech
}
