import { expect, test } from 'vitest'
import { correctionPrompt, parseDialogue } from '../../src/backend/llm/dialogue-output.js'

const actor = {
  name: '祥子',
  id: 'actor',
  formId: 'black',
  modelVersion: 'v3',
  performances: { motions: [{ id: 'nod' }], expressions: [{ id: 'smile' }] },
  deliveries: [{ id: 'casual' }],
  voiceStyles: [{ id: 'formal' }]
}
const request = {
  mode: 'single-character',
  characters: [actor],
  options: { translationLanguage: null }
}
const translated = { ...request, options: { translationLanguage: 'Chinese' } }
const line = { speaker: '祥子', text: '「} \\"[ ]」', emotion: 'like' }
const full = JSON.stringify({ lines: [line] })

test.each([
  '以下是回复。\n```json\n' + full + '\n```\n以上。',
  JSON.stringify([line]),
  JSON.stringify(line),
  JSON.stringify({ lines: line }),
  full.slice(0, -2),
  full.slice(0, -1),
  full.replace('}]', '},]'),
  full.replace('"lines"', "'lines'")
])('从完整台词恢复唯一结构 %s', (text) => {
  const result = parseDialogue(text, request)
  expect(result.lines?.[0]).toMatchObject({
    speakerLabel: '祥子',
    text: line.text,
    emotion: 'like'
  })
  expect(result.fixes.length).toBeGreaterThan(0)
})

test.each([
  '自然语言台词',
  full + full,
  '说明' + full + JSON.stringify({ lines: [{ ...line, text: '其他' }] }),
  '{"lines":[{"speaker":"祥子","text":"未结束',
  full.slice(0, -2) + ', {"text":"半句',
  full.slice(0, -2) + ',',
  full.slice(0, -2) + ',null]}',
  '{"lines":[]}',
  JSON.stringify({ lines: Array(101).fill(line) })
])('拒绝多份、残缺、空白或超过上限的台词 %s', (text) => {
  const result = parseDialogue(text, request)
  expect(result.lines).toBeUndefined()
  expect(result.draft).toBeUndefined()
  expect(result.issues.length).toBeGreaterThan(0)
})

test('单人仅补缺失署名，不猜昵称、错误类型或小剧场中唯一演员的名字', () => {
  for (const speaker of [null, undefined, '  ']) {
    const text = JSON.stringify({ ...line, speaker })
    expect(parseDialogue(text, request).lines[0].speakerLabel).toBe('祥子')
    expect(parseDialogue(text, { ...request, mode: 'scripted-dialogue' }).lines).toBeUndefined()
  }
  for (const speaker of ['小祥', 'assistant', [], 42]) {
    const result = parseDialogue(
      JSON.stringify({ lines: [line, { ...line, speaker }] }),
      translated
    )
    expect(result.draft).toBeUndefined()
    const prompt = correctionPrompt(result, translated, null)
    expect(prompt).toContain('第 2 条的 speaker')
    expect(prompt).toContain('祥子')
    expect(prompt).not.toContain('小祥')
  }
})

test('语气、声线、情绪和两个演出通道独立回退，不靠文字判断语言', () => {
  const result = parseDialogue(
    JSON.stringify({
      lines: [
        {
          text: '大丈夫？',
          delivery: 'bad',
          voiceStyle: 'bad',
          emotion: 'unknown',
          performance: { motion: 'nod', expression: 'bad' }
        },
        {
          ...line,
          emotion: 'neutral',
          delivery: 'casual',
          voiceStyle: 'formal',
          performance: { motion: 'bad', expression: 'smile' }
        }
      ]
    }),
    request
  )
  expect(result.lines[0]).toMatchObject({
    emotion: 'neutral',
    performance: { motion: 'nod', expression: 'auto' }
  })
  expect(result.lines[0]).not.toHaveProperty('voiceStyle')
  expect(result.lines[0]).not.toHaveProperty('delivery')
  expect(result.lines[1]).toMatchObject({
    emotion: 'neutral',
    delivery: 'casual',
    voiceStyle: 'formal',
    performance: { motion: 'auto', expression: 'smile' }
  })
  expect(JSON.stringify(result.fixes)).not.toContain('大丈夫')
})

const raw = [
  { ...line, text: '一' },
  { ...line, text: '二', translation: '第二句' },
  { ...line, text: '三', translation: ' ' }
]
const { draft } = parseDialogue(JSON.stringify({ lines: raw }), translated)
const entries = [
  { index: 3, translation: '第三句' },
  { index: 1, translation: '第一句' }
]
test('补译可乱序或返回完整台词，已有字段必须逐个保留', () => {
  const lines = raw.map((item, i) => ({ ...item, translation: ['第一句', '第二句', '第三句'][i] }))
  for (const output of [{ translations: entries }, { lines }]) {
    const result = parseDialogue(JSON.stringify(output), translated, draft)
    expect(result.lines.map((x) => x.translation)).toEqual(lines.map((x) => x.translation))
  }
  for (const modified of [
    { text: '新句' },
    { translation: '改译' },
    { emotion: 'fear' },
    { speaker: '其他' }
  ]) {
    const changed = structuredClone(lines)
    Object.assign(changed[1], modified)
    expect(
      parseDialogue(JSON.stringify({ lines: changed }), translated, draft).lines
    ).toBeUndefined()
  }
  expect(draft.raw).toEqual(raw)
})
test.each([
  [entries.slice(1)],
  [[...entries, ...entries]],
  [[{ index: 0, translation: '错位' }, entries[1]]],
  [[entries[0], { index: 1, translation: '  ' }]],
  [[entries[0], { index: '1', translation: '错误类型' }]]
])('补译编号必须一一对应，译文不能为空 %j', (translations) => {
  expect(parseDialogue(JSON.stringify({ translations }), translated, draft).lines).toBeUndefined()
})

test('服务端报告达到长度上限时，末句闭合也不能擅自补齐整轮', () => {
  expect(parseDialogue(full.slice(0, -2), request, null, true).lines).toBeUndefined()
})
