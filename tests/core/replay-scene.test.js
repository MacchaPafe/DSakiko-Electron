import { expect, test } from 'vitest'
import { Conversations } from '../../src/backend/conversation/interface.js'
import { replayIdentity, replaySelections } from '../../src/backend/conversation/replay-scene.js'
import { alignSoloReplay } from '../../src/renderer/src/features/home/solo-replay.js'

test('剧场只保存服装身份，重装后按来源找新包，缺失的另一位保持当前服装', () => {
  const source = { kind: 'modelscope', id: 'tomori:spring' }
  const first = { id: 'v1', source, presentation: { model: { id: 'file-old' } } }
  const form = { id: 'main', models: [first] }
  const roles = new Map([['tomori', { forms: [form] }]])
  const scene = {
    slots: [
      {
        id: 'tomori',
        displayName: '灯',
        outfitKey: JSON.stringify(['main', 'v1']),
        presentation: first.presentation
      },
      { id: 'anon', displayName: '爱音', outfitKey: JSON.stringify(['main', 'missing']) }
    ]
  }
  const history = replayIdentity(scene, roles)
  expect(JSON.stringify(history)).not.toContain('file-old')
  form.models = [{ id: 'v2', source }]
  const current = { formId: 'main', modelOverrides: { main: 'default' } }
  const chat = { meta: { settings: { characters: { tomori: current, anon: current } } } }
  expect(replaySelections(chat, history.slots, roles).meta.settings.characters).toEqual({
    tomori: { formId: 'main', modelOverrides: { main: 'v2' } },
    anon: current
  })
  expect(chat.meta.settings.characters.tomori).toBe(current)
  expect(replayIdentity(scene, null).slots[0]).toEqual({ id: 'tomori', displayName: '灯' })
})

test('旧电脑返回另一资源包时，单人只在当前模型查找唯一同名动作，不借用旧路径与时标', () => {
  const scene = (id) => ({ slots: [{ id: 'actor', presentation: { model: { id } } }] })
  const saved = {
    scene: scene('before'),
    guides: [
      {
        performance: { motion: 'mtn_note01', expression: 'exp_smile02' },
        resolvedPerformance: { motionCues: [{ atMs: 20 }] }
      }
    ]
  }
  const current = scene('now')
  const surface = {
    adapter: { version: 'v3' },
    motionGroups: { Default: [{ File: 'motions/mtn_note01_C.motion3.json' }] }
  }
  const result = alignSoloReplay(saved, current, surface)
  expect(result.scene.slots[0].presentation.model.id).toBe('now')
  expect(result.guides[0].resolvedPerformance.motion.member).toBe(
    'motions/mtn_note01_C.motion3.json'
  )
  expect(result.guides[0].resolvedPerformance.motionCues).toBeUndefined()
  expect(result.guides[0].resolvedPerformance.expression).toBeNull()
  expect(saved.guides[0].resolvedPerformance.motionCues).toHaveLength(1)
  surface.motionGroups.Default.push({ File: 'other/mtn_note01_C.motion3.json' })
  expect(alignSoloReplay(saved, current, surface).guides[0].resolvedPerformance.motion).toBeNull()
})

test('剧场单侧旧包损坏时只回退该侧，按两位实际演员重新确认朝向', async () => {
  const service = Object.create(Conversations.prototype)
  service.characters = {
    async get() {
      return { forms: [{ id: 'main', models: [{ id: 'old' }, { id: 'new' }] }] }
    },
    async resolveCapabilities(id, { formId, modelId }) {
      if (id === 'right' && modelId === 'old') throw Error('模型损坏')
      return {
        formId,
        modelId,
        displayName: id,
        modelVersion: 'v3',
        motionDirections: { nod: ['L', 'R'] },
        presentation: { model: { id: id + '-' + modelId } }
      }
    }
  }
  const now = { formId: 'main', modelOverrides: { main: 'new' } }
  const chat = {
    mode: 'scripted-dialogue',
    characterIds: ['left', 'right'],
    turns: [],
    meta: {
      settings: {
        characters: { left: now, right: now },
        presentation: {
          characters: { left: { scale: 1.6 } },
          orientation: 'face-to-face',
          background: { id: 'garden' }
        }
      }
    }
  }
  const turn = {
    meta: {
      replayScene: {
        version: 2,
        slots: chat.characterIds.map((id) => ({
          id,
          displayName: id + '原名',
          outfit: { formId: 'main', modelId: 'old' }
        }))
      }
    }
  }
  const current = await service.scene(chat)
  const result = await service.replayStage(chat, turn, current)
  expect(result.slots.map((s) => s.presentation.model.id)).toEqual(['left-old', 'right-new'])
  expect(result.slots.map((s) => s.layout.direction)).toEqual(['L', 'R'])
  expect(result.slots[0].layout.scale).toBe(1.6)
  expect(result.slots[1].displayName).toBe('right原名')
  expect(result.background).toEqual({ id: 'garden' })
  expect(current.slots[0].presentation.model.id).toBe('left-new')
})
