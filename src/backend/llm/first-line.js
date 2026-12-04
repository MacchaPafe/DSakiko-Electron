/** 从标准台词 JSON 的开头读取一个完整对象。引号里的括号、转义和嵌套演出参数均属于台词内容。
 * @param {((object: string) => void) | undefined} onObject 首句完整对象的原始 JSON。
 * @returns {(chunk: string) => void} 接受后续文本增量，最多回调一次。
 */
export function firstLineReader(onObject) {
  let prefix = ''
  let object = ''
  let depth = 0
  let quoted = false
  let escaped = false
  let done = false
  return (chunk) => {
    if (done || !onObject) return
    for (const char of chunk) {
      if (object.length + prefix.length >= 32768) {
        done = true
        return
      }
      if (!depth) {
        prefix += char
        if (char !== '{' || prefix.trim() === '{') continue
        if (!/^\s*\{\s*"lines"\s*:\s*\[\s*\{$/.test(prefix)) {
          done = true
          return
        }
      }
      object += char
      if (escaped) escaped = false
      else if (quoted && char === '\\') escaped = true
      else if (char === '"') quoted = !quoted
      else if (!quoted && char === '{') depth++
      else if (!quoted && char === '}' && --depth === 0) {
        done = true
        onObject(object)
        return
      }
    }
  }
}
