import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { selectVoice } from '../../src/backend/speech/voice-selection.js'
import { turboPatch, turboPreference } from '../../src/shared/turbo-voice.js'
import {
  matchesTurboPackage,
  recommendsTurbo
} from '../../src/backend/setup/turbo-recommendation.js'
import { fingerprint } from '../../src/backend/core/support.js'
import { builtinCharacterFixtures } from '../helpers/builtin-characters.js'
import { turboPackages } from '../helpers/turbo-packages.js'
import published from '../../resources/setup/published-packages.json'

const cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'turbo-packages-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const { voice, setupOptions, fetch } = turboPackages()
  const backend = await createCoreBackend({
    appDataRoot: join(root, 'app'),
    resourceLibraryRoot: join(root, 'library'),
    cacheRoot: join(root, 'cache'),
    scanReminders: false,
    builtinDirectory: await builtinCharacterFixtures(root),
    setupOptions,
    fetch
  })
  cleanups.push(() => backend.close())
  const { characters, setup, settings, assets } = backend
  for (const id of ['anon', 'soyo'])
    await characters.save({
      id,
      name: id,
      revision: 0,
      defaultFormId: 'default',
      knowledgeMappings: [],
      extensions: {},
      forms: [
        {
          id: 'default',
          displayName: id,
          description: '',
          avatar: null,
          themeColor: null,
          models: [],
          defaultModelId: null,
          voice: null
        }
      ]
    })
  async function install(selection, options = {}) {
    const plan = await setup.createPlan({ kind: 'download', managed: true, selection, ...options })
    await setup.start(plan.id)
    await expect.poll(async () => (await setup.getJob(plan.id)).status).not.toBe('running')
    expect(await setup.getJob(plan.id)).toMatchObject({ status: 'succeeded' })
  }
  async function installVoice(enabled) {
    const review = await setup.reviewVoiceUpdate('voice.anon')
    const voiceUpdate = {
      ...review,
      forms: review.forms.map((f) => ({ id: f.id, items: f.changes.filter((c) => !c.modified) }))
    }
    if (enabled !== undefined) voiceUpdate.turboChoice = { ...review.turboOption, enabled }
    await install(['voice.anon'], { voiceUpdate })
    return review
  }
  async function selected(id = 'anon', formId) {
    const role = await characters.resolveCapabilities(id, { formId })
    const effective = await selectVoice(role, await settings.get(), assets, () =>
      setup.installations()
    )
    return effective.voice.sovitsWeights.id !== role.voice.sovitsWeights.id
  }
  async function choices() {
    const { groups } = await setup.getCatalog({ managed: true, selection: ['gsv.v5turbo'] })
    return groups.flatMap((g) => g.options).find((o) => o.id === 'gsv.v5turbo').turboChoices
  }
  return { setup, settings, characters, install, installVoice, selected, choices, voice }
}

test('已发布的三包按内容识别，其他同名包和仅本地扫描匹配的材料不参与', () => {
  for (const { id } of published.voices.components) {
    const paths = published.voices.files
      .filter((f) => f.path.startsWith(id.slice(6) + '/'))
      .map((f) => [f.path, f.sha256])
      .sort((a, b) => a[0].localeCompare(b[0]))
    const contentId = fingerprint(paths)
    expect(recommendsTurbo({ id, contentId })).toBe(true)
    expect(recommendsTurbo({ id, contentId: 'other' })).toBe(false)
    expect(
      matchesTurboPackage({ id, contentId, status: 'ready', characterId: 'import' }, 'import', {
        voicePackageId: id
      })
    ).toBe(false)
  }
})
test('先装底模，更新语音后跟随推荐，保留改过的参考与关闭选择', async () => {
  const { install, installVoice, selected, settings, voice, characters } = await fixture()
  await install(['gsv.v5turbo'])
  expect((await installVoice()).turboOption.before).toBe('auto')
  expect(await selected()).toBe(true)
  expect(turboPreference(await settings.get(), 'anon')).toBe('auto')
  const role = await characters.get('anon')
  role.forms[0].voice.defaultReference.text = '自定义读音'
  await characters.save(role)
  voice('anon', '语气二')
  await installVoice(false)
  expect(await selected()).toBe(false)
  voice('anon', '语气三')
  expect((await installVoice()).turboOption.before).toBe('disabled')
  expect(await selected()).toBe(false)
  expect((await characters.get('anon')).forms[0].voice.defaultReference.text).toBe('自定义读音')
})
test('后装共享模型可逐个选择，取消的角色保持原模型', async () => {
  const { install, installVoice, choices, selected, settings } = await fixture()
  expect((await installVoice()).turboOption).toBeUndefined()
  await install(['voice.soyo'])
  expect(await selected()).toBe(false)
  const available = await choices()
  expect(available.map((item) => item.characterId).sort()).toEqual(['anon', 'soyo'])
  await install(['gsv.v5turbo'], {
    turboChoices: [{ ...available.find((o) => o.characterId === 'soyo'), enabled: false }]
  })
  expect(await selected()).toBe(true)
  expect(await selected('soyo')).toBe(false)
  expect(await settings.get('v5TurboDisabledCharacters')).toEqual(['soyo'])
})
test('同时安装自动采用推荐，改用自己的权重时停止跟随，明确开启仍然生效', async () => {
  const { install, selected, characters, settings } = await fixture()
  await install(['voice.anon', 'gsv.v5turbo', 'voice.soyo'], { managed: false })
  expect(await selected()).toBe(true)
  const role = await characters.get('anon')
  role.forms[0].voice.gptWeights = (await characters.get('soyo')).forms[0].voice.gptWeights
  await characters.save(role)
  expect(await selected()).toBe(false)
  await settings.update(turboPatch(await settings.get(), [{ characterId: 'anon', enabled: true }]))
  expect(await selected()).toBe(true)
  await settings.applyTurboChoices([{ characterId: 'anon', before: 'auto', enabled: false }])
  expect(await selected()).toBe(true)
})

test('双人格只更新一方时保留另一方原模型，本地应用后也能跟随推荐', async () => {
  const { characters, setup, install, voice, selected } = await fixture()
  const role = await characters.get('anon')
  role.forms.push({ ...role.forms[0], id: 'second', displayName: '另一人格' })
  await characters.save(role)
  voice('anon', '旧版', 'v2ProPlus')
  await install(['gsv.v5turbo', 'voice.anon'])
  expect(await selected()).toBe(false)
  voice('anon', '新版')
  function choose(review) {
    return { ...review, forms: review.forms.map((f) => ({ id: f.id, items: f.changes })) }
  }
  const review = await setup.reviewVoiceUpdate('voice.anon', 'default')
  await install(['voice.anon'], { voiceUpdate: choose(review) })
  expect(await selected()).toBe(true)
  expect(await selected('anon', 'second')).toBe(false)
  const local = await setup.reviewVoiceUpdate('voice.anon', 'second', true)
  await setup.applyVoiceUpdate(choose(local))
  expect(await selected('anon', 'second')).toBe(true)
  expect(await selected()).toBe(true)
})

test('取消安装不写入偏好，安装期间的手动选择优先', async () => {
  const { installVoice, choices, setup, settings, selected } = await fixture()
  await installVoice()
  const [item] = await choices()
  const request = {
    kind: 'download',
    managed: true,
    selection: ['gsv.v5turbo'],
    turboChoices: [{ ...item, enabled: false }]
  }
  const cancelled = await setup.createPlan(request)
  await setup.controlJob(cancelled.id, 'cancel')
  expect(turboPreference(await settings.get(), 'anon')).toBe('auto')
  const next = await setup.createPlan(request)
  await settings.update(turboPatch(await settings.get(), [{ characterId: 'anon', enabled: true }]))
  await setup.start(next.id)
  await expect.poll(async () => (await setup.getJob(next.id)).status).toBe('succeeded')
  expect(turboPreference(await settings.get(), 'anon')).toBe('enabled')
  expect(await selected()).toBe(true)
})
