/** 按行接收 Python 输出。UTF-8 解码交给流，跨块行在宿主收到行尾时打时间戳。 */
export function observeSpeechLines(stream, onLine) {
  let pending = ''
  let truncated = false
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    const parts = chunk.split('\n')
    for (let i = 0; i < parts.length; i++) {
      const available = 16384 - pending.length
      if (parts[i].length > available) truncated = true
      pending += parts[i].slice(0, available)
      if (i < parts.length - 1) {
        onLine(pending.trimEnd() + (truncated ? '…' : ''))
        pending = ''
        truncated = false
      }
    }
  })
  stream.on('end', () => {
    if (pending) onLine(pending.trimEnd() + (truncated ? '…' : ''))
  })
}

/** Python 第三方依赖会直接打印待合成台词。反馈包只采纳可识别的技术行。 */
export function speechExportText(text) {
  if (typeof text !== 'string') return '[已省略输出]'
  const line = text.trim()
  if (line === 'Traceback (most recent call last):') return line
  const frame = line.match(/^File "([^"]+)", line (\d+)(?:, in ([\w<>]+))?$/)
  if (frame) {
    const file = frame[1].split(/[\\/]/).pop()
    return (
      'File ' +
      (/^[\w.-]+\.py$/.test(file) ? file : '[文件]') +
      ', line ' +
      frame[2] +
      (frame[3] ? ', in ' + frame[3] : '')
    )
  }
  const type = line.match(/^([\w.]{1,80}(?:Error|Warning|Exception))(?::|$)/)
  if (type) {
    const decodeError = line.match(
      /^UnicodeDecodeError: '[\w.-]{1,48}' codec can't decode (?:byte 0x[\da-f]{2} in position \d+|bytes in position \d+-\d+): (?:illegal multibyte sequence|invalid (?:start|continuation) byte|unexpected end of data|ordinal not in range\(\d+\))$/i
    )
    if (decodeError) return line
    const reason = line.match(
      /\b(CUDA out of memory|No such file or directory|Permission denied|No module named|Connection refused|Device or resource busy)\b/i
    )
    return type[1] + (reason ? ': ' + reason[1] : '')
  }
  if (/^#+\s*(?:切分文本|提取文本Bert特征|推理|合成音频)\s*#+$/i.test(line)) return line
  return '[已省略自由文本]'
}
