import { describe, expect, it, vi } from 'vitest'
import {
  deriveCharacterTheme,
  contrastRatio
} from '../../src/renderer/src/styles/character-theme.js'
import { modelOptions } from '../../src/renderer/src/features/home/model-labels.js'
import { HomeFlow, selectedModel } from '../../src/renderer/src/features/home/home-flow.js'
import { selectPortraitExpression } from '../../src/renderer/src/performance/portrait-expression.js'
import characters from '../../src/backend/characters/bang-dream.json' with { type: 'json' }

const connection = (id, name, ids) => ({ id, name, models: ids.map((id) => ({ id })) })

describe('角色主题与模型选择', () => {
  it('全目录均有展示名并保留乐队艺名的特殊写法', () => {
    const names = Object.fromEntries(characters.map((role) => [role.id, role.romanName]))
    for (const role of characters) expect(role.romanName, role.id).toMatch(/\S/)
    expect(names).toMatchObject({
      anon: 'Anon',
      tomori: 'Tomori',
      rana: 'Rāna',
      pareo: 'PAREO',
      chuchu: 'CHU²'
    })
  })
  it('两套色板分别缓存，极端种子色和全部目录角色在选中面、弹层和按钮上均可读', () => {
    for (const seed of [
      '#ffffff',
      '#000000',
      '#fffed0',
      '#071647',
      '#777777',
      ...characters.map((c) => c.themeColor)
    ]) {
      const dark = deriveCharacterTheme(seed, 'dark')
      const light = deriveCharacterTheme(seed)
      expect(dark).not.toBe(light)
      expect(dark).toBe(deriveCharacterTheme(seed.toLowerCase(), 'dark'))
      for (const palette of [dark, light]) {
        for (const background of [
          palette.soft,
          palette.primaryForeground,
          palette === dark ? '#30333F' : '#FAF9F6'
        ]) {
          expect(contrastRatio(palette.primary, background), seed).toBeGreaterThanOrEqual(4.5)
        }
        expect(contrastRatio(palette.speaker, '#2B2421')).toBeGreaterThanOrEqual(6.5)
      }
    }
    for (const seed of [null, '', '#12', 'red'])
      expect(deriveCharacterTheme(seed, 'dark')).toBeNull()
  })
  it.each([0, 1, 3, 4, 10, 11])('保留 %i 个模型的身份和顺序', (count) => {
    const ids = Array.from({ length: count }, (_, i) => 'project/' + i + 'x'.repeat(280))
    const options = modelOptions([connection('a', '本机', ids)])
    expect(options.map((o) => o.display)).toEqual(ids)
    expect(options.map((o) => JSON.parse(o.value).modelId)).toEqual(ids)
  })
  it('同名不丢失版本、量化、家族和连接，支持简称检索', () => {
    const ids = ['openai/gpt-5.4', 'deepseek-flash', 'deepseek-pro-32B-Q4', 'user/flash-test']
    const simple = modelOptions([connection('first', '本机', ids)])
    expect(simple.map((o) => o.display)).toEqual([
      'GPT-5.4',
      'Flash',
      'Pro-32B-Q4',
      'user/flash-test'
    ])
    const options = modelOptions([
      connection('first', '本机', ids),
      connection('second', '本机', ['deepseek-flash', 'gpt-5.4', 'Flash'])
    ])
    expect(new Set(options.map((o) => o.display)).size).toBe(options.length)
    expect(options[1].keywords).toContain('Flash')
    expect(options[1].display).toContain('first')
    expect(options[4].display).toContain('second')
  })
  it('选择未写完不能误发，失败保留草稿和旧选择，切走后丢弃迟到错误', async () => {
    const pending = Promise.withResolvers()
    const patchSettings = vi.fn(() => pending.promise)
    const conversations = { patchSettings, createTurn: vi.fn() }
    const flow = new HomeFlow({ conversations })
    const target = { characterId: 'a', tab: 'single-character', chatId: 'c' }
    const old = { connectionId: 'local', modelId: 'old' }
    const next = { ...old, modelId: 'new' }
    const snapshot = { chat: { meta: { settings: { generation: old } } } }
    flow.update({ target, connections: [connection('local', '本机', ['old', 'new'])], snapshot })
    flow.setDraft('草稿')
    const save = flow.chooseModel(next)
    expect(flow.input().savingModel).toBe(true)
    await flow.send()
    expect(conversations.createTurn).not.toHaveBeenCalled()
    pending.reject(new Error('保存失败'))
    await save
    expect(flow.input().savingModel).toBeUndefined()
    expect(flow.state.problem).toBe('保存失败')
    expect(flow.state.draft).toBe('草稿')
    expect(selectedModel(flow.state)).toEqual(old)
    const late = flow.chooseModel(next)
    flow.update({ target: { ...target, chatId: 'c2' } })
    await late
    expect(flow.state.problem).toBeNull()
  })
  it('侧栏肖像优先选浅笑，兼容 V2/V3 与自定义命名并排除面具状态', () => {
    expect(
      selectPortraitExpression({
        FileReferences: {
          Expressions: [
            { Name: 'exp_idle01', File: 'expressions/exp_idle01.exp3.json' },
            { Name: 'exp_smile02', File: 'expressions/exp_smile02.exp3.json' },
            { Name: 'exp_smile01', File: 'expressions/exp_smile01.exp3.json' }
          ]
        }
      })
    ).toBe('exp_smile01')

    expect(
      selectPortraitExpression({
        expressions: [
          { name: 'mask_smile', file: 'exp/mask_smile.exp.json' },
          { name: 'sad_smile', file: 'exp/sad_smile.exp.json' },
          { name: 'f01', file: 'exp/happy_face.exp.json' }
        ]
      })
    ).toBe('f01')

    expect(
      selectPortraitExpression({
        FileReferences: {
          Expressions: [{ Name: 'exp_sad01', File: 'expressions/exp_sad01.exp3.json' }]
        }
      })
    ).toBeNull()
    expect(selectPortraitExpression(null)).toBeNull()
  })
})
