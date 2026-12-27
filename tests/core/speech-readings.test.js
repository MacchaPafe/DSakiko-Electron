import { expect, test, vi } from 'vitest'
import { applyPronunciation, validReadings } from '../../src/shared/japanese-readings.js'
import { selectVoice } from '../../src/backend/speech/voice-selection.js'
import { voiceDefinition } from '../../src/backend/setup/voice-reuse.js'
import { resourceFetch, voiceDownloadSource } from '../../src/backend/setup/download.js'

const speaker = { id: 'user-created', bangDreamId: 'anon' }
const read = (text, rules = [], role = speaker, overrides = []) =>
  applyPronunciation(text, overrides, 'ja', rules, role)

test('说话角色使用绑定的身份，全名优先，原文只消费一次', () => {
  expect(read('椎名立希と立希、燈、爽世、休もっか？')).toBe(
    'しいなたきとりっきー、ともりん、そよりん、やすもっか？'
  )
  expect(read('立希、燈、爽世', [], { id: 'anon' })).toBe('たき、ともり、そよ')
  expect(read('立希', [{ text: '立希', reading: '別名' }])).toBe('りっきー')
  const rule = { characterId: speaker.id, text: '立希', reading: '祥子' }
  expect(read('立希', [rule])).toBe('祥子')
  expect(read('立希', [rule], { ...speaker, id: 'clone' })).toBe('りっきー')
  expect(read('立希', [{ ...rule, disabled: true }])).toBe('たき')
  expect(read('立希', [rule], speaker, [{ text: '立希', reading: 'LIVE' }])).toBe('LIVE')
  expect(applyPronunciation('爱音和立希', [], 'zh', [rule], speaker)).toBe('爱音和立希')
})
test('演出名变体与用户覆盖共用候选，保留英文单词边界', () => {
  expect(read('MyGO!!!!!の1stライブ、10th LIVEとYouTube')).toBe(
    'マイゴのファーストライブ、テンスライブとユーチューブ'
  )
  expect(read('MyGO!!!!!', [{ text: 'MyGO', reading: 'まいご' }])).toBe('まいご')
  expect(read('21st LIVE I LIVE here. MyGoods YouTuber')).toBe(
    '21st LIVE I LIVE here. MyGoods YouTuber'
  )
  expect(read('YouTube', [{ text: 'YouTube', reading: '動画', disabled: true }])).toBe('YouTube')
})
test('设置拒绝空白、重复、跨层歧义和未知字段', () => {
  const rule = { text: '立希', reading: 'たき' }
  expect(validReadings([rule, { ...rule, characterId: 'anon' }])).toBe(true)
  expect(validReadings([rule, rule])).toBe(false)
  for (const invalid of [
    { reading: '' },
    { text: ' ' },
    { enabled: 1 },
    { disabled: 1 },
    { characterId: '' }
  ])
    expect(validReadings([{ ...rule, ...invalid }])).toBe(false)
})
test('共享底模选择不修改角色原权重，离线后可继续使用原模型', async () => {
  const role = { ...speaker, voice: { sovitsWeights: { id: 'custom' }, gptWeights: { id: 'gpt' } } }
  const v5turbo = { baseSovits: { id: 'turbo' }, vocoder: { id: 'vocoder' } }
  const settings = {
    v5TurboCharacters: [role.id],
    speechStartup: { gptSovits: { resources: { versions: { v5turbo } } } }
  }
  const assets = { localPath: vi.fn(async (ref) => ref.id) }
  const selected = await selectVoice(role, settings, assets)
  expect(selected.voice).toEqual({ sovitsWeights: { id: 'turbo' }, gptWeights: { id: 'gpt' } })
  expect(role.voice.sovitsWeights.id).toBe('custom')
  assets.localPath.mockRejectedValueOnce(new Error('离线'))
  expect(await selectVoice(role, settings, assets)).toBe(role)
  const metadata = {
    schemaVersion: 1,
    characterId: 'anon',
    architecture: 'v5turbo',
    weights: { gpt: 'a', sovits: '@shared' },
    forms: { default: { defaultReference: { audio: 'b', text: 'あ', language: 'ja' } } }
  }
  const refs = { 'anon/a': { id: 'gpt' }, 'anon/b': { id: 'ref' }, 'anon/tuned': { id: 'tuned' } }
  const resolve = () => voiceDefinition({ characterId: 'anon' }, refs, metadata).forms.default
  expect(resolve()).toMatchObject({ sharedSovits: 'v5turbo', sovitsWeights: null })
  metadata.weights.sovits = 'tuned'
  expect(resolve().sovitsWeights).toEqual({ id: 'tuned' })
})
test('V5 默认从项目 ModelScope 下载，切换镜像后仅接受相应 CDN 和指定权重', async () => {
  const source = voiceDownloadSource('gsv-turbo', 'huggingface')
  const name = 'gsv-v5-pretrained/vocoder.pth'
  const mirror = voiceDownloadSource('gsv-turbo')
  const download = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect('https://cdn-lfs-cn-1.modelscope.cn/file'))
    .mockResolvedValueOnce(new Response('ok'))
  expect((await resourceFetch(mirror, name, { fetch: download })).ok).toBe(true)
  expect(download.mock.calls[0][0]).toBe(
    'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/' + name
  )
  download.mockResolvedValueOnce(Response.redirect('https://us.aws.cdn.hf.co/file'))
  await expect(resourceFetch(mirror, name, { fetch: download })).rejects.toMatchObject({
    problem: { code: 'resource_redirect_denied' }
  })
  for (const site of [mirror, source]) {
    await expect(resourceFetch(site, 'other.pth', { fetch: download })).rejects.toMatchObject({
      problem: { code: 'resource_source_denied' }
    })
  }
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect('https://us.aws.cdn.hf.co/file'))
    .mockResolvedValueOnce(new Response('ok'))
  expect((await resourceFetch(source, name, { fetch })).ok).toBe(true)
  expect(fetch.mock.calls[0][0]).toBe(
    'https://huggingface.co/lj1995/GPT-SoVITS/resolve/main/' + name
  )
  fetch.mockResolvedValueOnce(Response.redirect('https://us.aws.cdn.hf.co.example.org/file'))
  await expect(resourceFetch(source, name, { fetch })).rejects.toMatchObject({
    problem: { code: 'resource_redirect_denied' }
  })
})

test('语音包更新按语气逐项比对，用户替换的录音不会被默认覆盖', async () => {
  const { voiceChanges, voiceBaseline, applyVoiceChanges } =
    await import('../../src/backend/setup/voice-update.js')
  const audio = { audio: 'a.wav', text: '大丈夫', language: 'ja' }
  const refs = Object.fromEntries(['g', 's', 'a.wav'].map((name) => ['anon/' + name, { id: name }]))
  const definition = {
    schemaVersion: 1,
    characterId: 'anon',
    architecture: 'v5turbo',
    weights: { gpt: 'g', sovits: 's' },
    forms: {
      default: {
        defaultReference: audio,
        emotions: { like: audio },
        deliveries: { comforting: audio }
      }
    }
  }
  const voice = voiceDefinition({ characterId: 'anon' }, refs, definition).forms.default
  const form = { voice: structuredClone(voice) }
  const baseline = voiceBaseline(voice)
  const incoming = structuredClone(voice)
  incoming.deliveries.comforting.text = '更新'
  const changes = voiceChanges(form, incoming, baseline)
  expect(changes).toMatchObject([{ key: 'delivery:comforting', modified: false }])
  form.voice.deliveries.comforting.text = '我的'
  expect(voiceChanges(form, incoming, baseline)[0].modified).toBe(true)
  applyVoiceChanges(form, incoming, changes, 'voice.anon')
  expect(form.voice.deliveries.comforting.text).toBe('我的')
  applyVoiceChanges(form, incoming, voiceChanges(form, incoming, baseline), 'voice.anon')
  expect(form.voice.deliveries.comforting.text).toBe('更新')
  expect(form.voice.emotions.like.text).toBe('大丈夫')
})

test('语音包声线限定当前形态，整套校验并保护本地修改', async () => {
  const { voiceChanges, voiceBaseline, applyVoiceChanges } =
    await import('../../src/backend/setup/voice-update.js')
  const { voiceStyleOptions, missingVoiceMaterials } =
    await import('../../src/shared/reply-voice.js')
  const refs = Object.fromEntries(['g', 's', 'a', 'b'].map((id) => ['role/' + id, { id }]))
  const audio = { audio: 'a', text: '朝', language: 'ja' }
  const style = {
    name: '礼貌',
    description: '公开场合使用',
    defaultReference: audio,
    deliveries: { quiet: { ...audio, audio: 'b' } }
  }
  const definition = {
    schemaVersion: 1,
    characterId: 'role',
    architecture: 'v2ProPlus',
    weights: { gpt: 'g', sovits: 's' },
    forms: { default: { defaultReference: audio, voiceStyles: { polite: style } } }
  }
  const read = () => voiceDefinition({ characterId: 'role' }, refs, definition).forms.default
  const latest = read()
  expect(voiceStyleOptions(latest)).toEqual([
    { id: 'polite', name: '礼貌', description: '公开场合使用' }
  ])
  expect(missingVoiceMaterials(latest)).toEqual([])
  const form = { voice: { ...latest } }
  delete form.voice.voiceStyles
  const changes = voiceChanges(form, latest, voiceBaseline(form.voice))
  expect(changes).toMatchObject([{ key: 'style:polite', modified: false }])
  applyVoiceChanges(form, latest, changes, 'voice.role')
  expect(form.voice.voiceStyles.polite.deliveries.quiet.audio).toEqual({ id: 'b' })
  const removed = { ...latest }
  delete removed.voiceStyles
  const removal = voiceChanges(form, removed, form.voiceBaseline)
  form.voice.voiceStyles.polite.deliveries.quiet.text = '我的'
  expect(voiceChanges(form, latest, form.voiceBaseline)[0]).toMatchObject({
    modified: true,
    currentMaterial: expect.stringContaining('低声')
  })
  expect(voiceChanges(form, removed, form.voiceBaseline)).toMatchObject([
    { modified: true, removed: true }
  ])
  applyVoiceChanges(form, removed, removal, 'voice.role')
  expect(form.voice.voiceStyles.polite.deliveries.quiet.text).toBe('我的')
  applyVoiceChanges(form, removed, voiceChanges(form, removed, voiceBaseline(latest)), 'voice.role')
  expect(form.voice.voiceStyles.polite).toBeUndefined()
  delete refs['role/b']
  expect(read()).toBeUndefined()
  for (const key of ['constructor', '__proto__', 'two words', '']) {
    definition.forms.default.voiceStyles = { [key]: style }
    expect(read).toThrow()
  }
})

test('新包按指定默认声线加载自定义语气，拒绝未定义或保留的语气标识', () => {
  const refs = Object.fromEntries(['g', 's', 'a', 'b'].map((id) => ['role/' + id, { id }]))
  const audio = { audio: 'a', text: '台词', language: 'ja' }
  const style = {
    name: '自然',
    description: '熟悉的朋友',
    defaultReference: audio,
    deliveries: { softly: { ...audio, audio: 'b' } }
  }
  const form = {
    defaultStyleId: 'casual',
    voiceStyles: { casual: style },
    deliveryDefinitions: { softly: { name: '悄悄话', description: '怕打扰别人' } }
  }
  const definition = {
    schemaVersion: 1,
    characterId: 'role',
    architecture: 'v2ProPlus',
    weights: { gpt: 'g', sovits: 's' },
    forms: { default: form }
  }
  const read = () => voiceDefinition({ characterId: 'role' }, refs, definition).forms.default
  expect(read()).toMatchObject({
    defaultStyleId: 'casual',
    defaultReference: { audio: { id: 'a' } },
    deliveries: { softly: { audio: { id: 'b' } } },
    deliveryDefinitions: form.deliveryDefinitions
  })
  form.deliveryDefinitions = {}
  expect(read).toThrow()
  form.deliveryDefinitions.default = { name: '默认', description: '保留' }
  style.deliveries = { default: audio }
  expect(read).toThrow()
})
