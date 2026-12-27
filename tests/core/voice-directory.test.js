import { expect, test } from 'vitest'
import { speakingOptions, styleDirectory, withStyles } from '../../src/shared/voice-directory.js'
import {
  voiceChanges,
  applyVoiceChanges,
  voiceBaseline
} from '../../src/backend/setup/voice-update.js'
import { CharacterCatalog } from '../../src/backend/characters/interface.js'

function ref(id) {
  return { audio: { id }, text: '原文 ' + id, language: 'ja' }
}
function sample() {
  const casual = {
    name: '自然',
    description: '和朋友交谈',
    defaultReference: ref('regular'),
    deliveries: { softly: ref('whisper'), upbeat: ref('happy') }
  }
  const publicStyle = {
    name: '礼貌',
    description: '正式场合',
    defaultReference: ref('formal'),
    deliveries: { softly: { text: '未完成' } }
  }
  return {
    gptWeights: { id: 'gpt' },
    sovitsWeights: { id: 'sovits' },
    emotions: { sadness: ref('sad') },
    deliveryDefinitions: { softly: { name: '悄悄话', description: '不想被听见' } },
    voiceStyles: { casual, publicStyle },
    defaultReference: structuredClone(casual.defaultReference),
    deliveries: structuredClone(casual.deliveries)
  }
}
test('旧通用录音只在整套一致时合并，目录只列可用材料及使用场景', () => {
  const voice = sample()
  expect(styleDirectory(voice).id).toBe('casual')
  const options = speakingOptions(voice)
  expect(options.voiceStyles).toHaveLength(2)
  expect(options.deliveries).toContainEqual({
    id: 'softly',
    name: '悄悄话',
    description: '不想被听见',
    styles: ['casual']
  })
  expect(JSON.stringify(options)).not.toContain('原文')
  voice.deliveries.softly.text = '自定义'
  expect(styleDirectory(voice).id).toBe('base')
  expect(Object.keys(styleDirectory(voice).styles)).toHaveLength(3)
})
test('无效声线回到指定默认，缺少语气时只用该声线的默认录音', async () => {
  const data = sample()
  const voice = withStyles(data, data.voiceStyles, 'publicStyle')
  const read = async (style) =>
    (await CharacterCatalog.prototype.resolveVoice({ voice }, 'sadness', 'softly', style)).voice
      .referenceText
  expect(await read('removed')).toBe('原文 formal')
  expect(await read('casual')).toBe('原文 whisper')
  expect(await read()).toBe('原文 formal')
})
test('更新已编辑的多声线包时只保护改过的录音、说明和开关', () => {
  const original = sample()
  const voice = withStyles(
    structuredClone(original),
    structuredClone(original.voiceStyles),
    'casual'
  )
  const form = { voice, replyVoiceEnabled: false }
  voice.deliveries.softly.text = '我的台词'
  voice.deliveryDefinitions.softly.description = '我的说明'
  const incoming = sample()
  incoming.voiceStyles.casual.deliveries.upbeat = ref('new')
  incoming.deliveries.upbeat = ref('new')
  incoming.voiceStyles.casual.deliveries.softly = ref('other')
  incoming.deliveries.softly = ref('other')
  const changes = voiceChanges(form, incoming, voiceBaseline(original))
  expect(changes.find((c) => c.key === 'tone:casual:softly')).toMatchObject({ modified: true })
  expect(changes.find((c) => c.key === 'tone:casual:upbeat')).toMatchObject({ modified: false })
  applyVoiceChanges(
    form,
    incoming,
    changes.filter((c) => !c.modified),
    'voice.test'
  )
  expect(form.replyVoiceEnabled).toBe(false)
  expect(form.voice.voiceStyles.casual.deliveries.upbeat).toEqual(ref('new'))
  expect(form.voice.deliveries.softly).toEqual({ ...ref('whisper'), text: '我的台词' })
  expect(form.voice.deliveryDefinitions.softly.description).toBe('我的说明')
})
test('单声线包新增自定义声线后仍能更新原来的录音', () => {
  const original = sample()
  delete original.voiceStyles
  const { styles, id } = styleDirectory(original)
  const form = {
    voice: withStyles(original, { ...styles, custom: sample().voiceStyles.publicStyle }, id)
  }
  const incoming = { ...original, defaultReference: ref('replacement') }
  const switched = { voice: withStyles(original, form.voice.voiceStyles, 'custom') }
  applyVoiceChanges(
    switched,
    incoming,
    voiceChanges(switched, incoming, voiceBaseline(original)),
    'voice.test'
  )
  expect(switched.voice.defaultReference).toEqual(ref('formal'))
  expect(switched.voice.voiceStyles[id].defaultReference).toEqual(ref('replacement'))
  applyVoiceChanges(
    form,
    incoming,
    voiceChanges(form, incoming, voiceBaseline(original)),
    'voice.test'
  )
  expect(form.voice.voiceStyles[id].defaultReference).toEqual(ref('replacement'))
  expect(form.voice.voiceStyles.custom.defaultReference).toEqual(ref('formal'))
})
