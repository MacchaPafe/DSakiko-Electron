import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { StorageSpace } from '../../src/main/storage-space.js'
import { prepareInstall } from '../../src/renderer/src/features/settings/use-voice-quote.js'
import { removalNotice } from '../../src/renderer/src/features/setup/presentation.js'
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
  return {
    setup,
    settings,
    characters,
    install,
    installVoice,
    selected,
    choices,
    voice,
    assets,
    speech: backend.speech
  }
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
  const edited = await characters.get('anon')
  edited.forms[1].voiceMode = 'original'
  await characters.save(edited)
  expect(await selected('anon', 'second')).toBe(false)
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

async function pick(setup, keys, mode = 'v5turbo') {
  const review = await setup.reviewVoiceUpdate('voice.anon')
  return {
    id: review.id,
    contentId: review.contentId,
    characterId: review.characterId,
    mode,
    forms: review.forms.map((form) => ({
      id: form.id,
      items: form.changes
        .filter((i) => keys.includes(i.key))
        .map(({ key, before }) => ({ key, before }))
    }))
  }
}

test('仅装 V5 时只下载 GPT、录音和共享模型，缺少原权重也能绑定；卸载可预警并重新安装', async () => {
  const { setup, characters, settings, install, assets } = await fixture()
  const request = await pick(setup, ['gptWeights', 'defaultReference'])
  const quote = await setup.quoteVoiceUpdate(request)
  expect(quote.dependencies).toEqual(['gsv.v5turbo'])
  const options = {
    kind: 'download',
    selection: ['voice.anon'],
    managed: true,
    voiceUpdate: { ...request, quote: quote.token }
  }
  const plan = await setup.createPlan(options)
  const job = await setup.readJob(plan.id)
  expect(job.planBytes.download).toBe(quote.bytes)
  expect(job.selected.at(-1).files.map((f) => f.path)).toEqual(['anon/a.ckpt', 'anon/c.wav'])
  await setup.start(plan.id)
  await expect.poll(async () => (await setup.getJob(plan.id)).status).toBe('succeeded')
  const role = await characters.resolveCapabilities('anon', {})
  expect(role.voice.sharedSovits).toBe('v5turbo')
  expect(role.voice.sovitsWeights).toBeFalsy()
  const select = async () =>
    selectVoice(role, await settings.get(), assets, () => setup.installations())
  expect((await select()).voice.sovitsWeights).toEqual(
    (await settings.get()).speechStartup.gptSovits.resources.versions.v5turbo.baseSovits
  )
  const preview = await setup.previewVersionRemoval('gsv.v5turbo')
  expect(preview.effects).toMatchObject([{ id: 'anon', effect: 'unavailable' }])
  expect(preview.bytes).toBeGreaterThan(0)
  await setup.uninstallVersion('gsv.v5turbo', preview.token)
  expect((await setup.installations())['voice.anon']).toBeTruthy()
  expect((await settings.get()).speechStartup.gptSovits.resources.versions.v5turbo).toBeUndefined()
  expect((await select()).voice).toBeNull()
  await install(['gsv.v5turbo'])
  expect((await select()).voice.sovitsWeights).toBeTruthy()
})

test('自定义两份权重仅更新参考，报价与任务一致，清理不丢绑定', async () => {
  const { setup, characters, install, selected } = await fixture()
  await install(['voice.soyo', 'gsv.v5turbo'])
  const role = await characters.get('anon')
  const custom = (await characters.get('soyo')).forms[0].voice
  role.forms[0].voice = custom
  await characters.save(role)
  const request = await pick(setup, ['defaultReference'])
  const quote = await setup.quoteVoiceUpdate(request)
  expect(quote.bytes).toBe(Buffer.byteLength('anon参考台词'))
  await install(['voice.anon'], { voiceUpdate: { ...request, quote: quote.token } })
  const voice = (await characters.get('anon')).forms[0].voice
  expect(voice.gptWeights).toEqual(custom.gptWeights)
  expect(voice.sovitsWeights).toEqual(custom.sovitsWeights)
  expect(voice.defaultReference.audio).not.toEqual(custom.defaultReference.audio)
  expect(await selected()).toBe(true)
  expect(Object.keys((await setup.installations())['voice.anon'].refs)).toEqual(['anon/c.wav'])
  expect(
    (await setup.reviewVoiceUpdate('voice.anon')).forms[0].changes.map((i) => i.modified)
  ).toEqual([true, true])
  await setup.cleanVoice('voice.anon')
  expect(await selected()).toBe(true)
})

test('清理完整包的冗余清单不删除安装记录，重复清理无副作用', async () => {
  const { setup, install, selected, characters } = await fixture()
  await install(['gsv.v5turbo', 'voice.anon'])
  const role = await characters.get('anon')
  expect((await setup.previewVoiceRemoval('voice.anon')).bytes).toBeGreaterThan(0)
  await setup.cleanVoice('voice.anon')
  expect(await selected()).toBe(true)
  expect((await setup.installations())['voice.anon'].refs['anon/voice.json']).toBeUndefined()
  expect((await setup.previewVoiceRemoval('voice.anon')).bytes).toBe(0)
  expect(await characters.get('anon')).toEqual(role)
})

test('不能跳过必需材料，不能提交过期报价', async () => {
  const { setup, install } = await fixture()
  await expect(setup.quoteVoiceUpdate(await pick(setup, ['gptWeights']))).rejects.toMatchObject({
    problem: { code: 'invalid_voice_selection' }
  })
  await expect(
    setup.quoteVoiceUpdate(await pick(setup, ['gptWeights', 'defaultReference'], 'original'))
  ).rejects.toMatchObject({ problem: { code: 'invalid_voice_selection' } })
  const selection = await pick(setup, ['gptWeights', 'defaultReference'])
  const quote = await setup.quoteVoiceUpdate(selection)
  await install(['gsv.v5turbo'])
  await expect(
    setup.createPlan({
      kind: 'download',
      selection: ['voice.anon'],
      managed: true,
      voiceUpdate: { ...selection, quote: quote.token }
    })
  ).rejects.toMatchObject({ problem: { code: 'revision_conflict' } })
})

test('版本卸载区分回退、停用与备用，确认失效或存在相关计划时保持原状态', async () => {
  const { setup, settings, install, characters, selected } = await fixture()
  await install(['gsv.v5turbo', 'voice.anon', 'voice.soyo'])
  const original = await characters.get('anon')
  const resources = await settings.get('speechStartup.gptSovits.resources')
  const encoder = original.forms[0].voice.gptWeights
  const id = 'gsv.v2ProPlus'
  await setup.activate({ id, status: 'ready', refs: { 'sv/encoder.ckpt': encoder } })
  resources.versions.v2ProPlus = { speakerEncoder: encoder }
  await settings.update({
    speechStartup: { gptSovits: { resources } },
    v5TurboCharacters: ['anon'],
    v5TurboDisabledCharacters: ['soyo']
  })
  const turbo = 'gsv.v5turbo'
  const old = await setup.previewVersionRemoval(turbo)
  expect(old.effects).toMatchObject([{ id: 'anon', effect: 'fallback', backup: 'v2ProPlus' }])
  const legacy = await setup.previewVersionRemoval(id)
  expect(legacy.effects).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'anon', effect: 'backup' }),
      expect.objectContaining({ id: 'soyo', effect: 'unavailable' })
    ])
  )
  expect(legacy.bytes).toBe(0)
  const plan = await setup.createPlan({ kind: 'download', managed: true, selection: [turbo] })
  await expect(setup.uninstallVersion(turbo, old.token)).rejects.toMatchObject({
    problem: { code: 'setup_busy' }
  })
  await setup.controlJob(plan.id, 'cancel')
  await characters.save({ ...original, name: '爱音' })
  await expect(setup.uninstallVersion(turbo, old.token)).rejects.toMatchObject({
    problem: { code: 'revision_conflict' }
  })
  expect(await selected()).toBe(true)
  const latest = await setup.previewVersionRemoval(turbo)
  await setup.uninstallVersion(turbo, latest.token)
  expect((await characters.get('anon')).forms).toEqual(original.forms)
  expect(await selected()).toBe(false)
  expect(turboPreference(await settings.get(), 'anon')).toBe('disabled')
  expect((await setup.installations())[id]).toBeTruthy()
  await expect(setup.previewVersionRemoval('gsv.models')).rejects.toMatchObject({
    problem: { code: 'invalid_resource_selection' }
  })
})

test('版本已卸载但文件被占用时保留提示，存储空间仅回收已解除引用的语音基础模型', async () => {
  const { setup, install, settings, assets } = await fixture()
  const id = 'gsv.v5turbo'
  await install([id])
  const { baseSovits, vocoder } = (await settings.get('speechStartup.gptSovits.resources')).versions
    .v5turbo
  const basePath = await assets.localPath(baseSovits)
  const vocoderPath = await assets.localPath(vocoder)
  const { asset: custom } = await assets.importAsset(
    {
      kind: 'bytes',
      name: 'custom.pth',
      mediaType: 'application/octet-stream',
      bytes: Buffer.from('custom')
    },
    'draft',
    'model'
  )
  const customPath = await assets.localPath(custom)
  await assets.releaseOwner('draft')
  await assets.addReferences('other', [vocoder])
  const page = new StorageSpace({
    backend: { assets, setup },
    directories: {
      appDataRoot: join(assets.roots.application, '..'),
      resourceLibraryRoot: assets.roots.library,
      cacheRoot: assets.roots.cache
    }
  })
  async function unused() {
    const library = (await page.overview()).find((root) => root.id === 'resourceLibraryRoot')
    return library.entries.find((entry) => entry.name === '未使用的语音基础模型')
  }
  expect(await unused()).toBeUndefined()
  const preview = await setup.previewVersionRemoval(id)
  const remove = vi.spyOn(assets.collector, 'remove').mockRejectedValueOnce(new Error('busy'))
  const result = await setup.uninstallVersion(id, preview.token)
  remove.mockRestore()
  expect((await setup.installations())[id]).toBeUndefined()
  expect(removalNotice(result)).toContain('1 个文件未能删除')
  expect(removalNotice(result)).toContain('1 个文件仍在使用')
  expect(await unused()).toMatchObject({ bytes: preview.bytes })
  expect(await page.clean(['unused-voice-models'])).toMatchObject([
    { bytes: preview.bytes, failed: [] }
  ])
  await expect(access(basePath)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(access(vocoderPath)).resolves.toBeUndefined()
  expect(await unused()).toBeUndefined()
  await assets.releaseOwner('other')
  expect(await unused()).toBeDefined()
  await page.clean(['unused-voice-models'])
  await expect(access(vocoderPath)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(access(customPath)).resolves.toBeUndefined()
})

test('回收中断时提示检查残留，已删除或未登记的文件不提示', () => {
  const result = { failed: [], skipped: [{ reason: 'not_registered' }], missing: [{ id: 'gone' }] }
  expect(removalNotice(result)).toBe('')
  expect(removalNotice({ ...result, aborted: true })).toContain('中断')
})

test('卸载预览只扣除将随本机语音进程退出的租约，保留其他进程和独立引用', async () => {
  const { setup, install, assets, speech, settings } = await fixture()
  const id = 'gsv.v5turbo'
  await install([id])
  const { baseSovits, vocoder } = (await settings.get('speechStartup.gptSovits.resources')).versions
    .v5turbo
  const expected = (await setup.previewVersionRemoval(id)).bytes
  const baseSize = (await assets.inspect(baseSovits)).sizeBytes
  expect(expected).toBeGreaterThan(baseSize)
  const pid = process.pid
  const lease = async (kind, files, processId = pid) => {
    const owner = await assets.createTemporaryOwner(kind, files)
    await assets.bindOwnerProcess(owner, processId)
    return owner
  }
  const startup = await lease('speech-base', [baseSovits, vocoder])
  const runtime = await lease('setup-runtime', [vocoder])
  const resident = await lease('speech-model', [baseSovits])
  speech.residentOwners.add(resident)
  speech.activeConnection = { processId: pid }
  let stops = 0
  speech.restart = async () => {
    stops++
    await assets.releaseProcessOwner(startup, pid)
    await assets.releaseProcessOwner(runtime, pid)
    return pid
  }
  const preview = await setup.previewVersionRemoval(id)
  expect(preview.bytes).toBe(expected)
  expect((await setup.previewRuntimeRemoval('gsv')).modelBytes).toBe(expected)
  expect(stops).toBe(0)
  expect((await assets.state()).owners[startup]).toContain(baseSovits.id)
  const other = await lease('speech-base', [vocoder], pid + 1)
  expect((await setup.previewVersionRemoval(id)).bytes).toBe(baseSize)
  const unrelated = await lease('speech-input', [baseSovits])
  expect((await setup.previewVersionRemoval(id)).bytes).toBe(0)
  await assets.releaseProcessOwner(unrelated, pid)
  await assets.releaseProcessOwner(other, pid + 1)
  await setup.uninstallVersion(id, preview.token)
  expect(stops).toBe(1)
  for (const ref of [baseSovits, vocoder])
    expect((await assets.state()).assets[ref.id]).toBeUndefined()
})

test('推荐安装只取共享模型，更新时保留自定义台词，卸载仍保留自定义配置', async () => {
  const { setup, characters, voice, install } = await fixture()
  const ids = ['voice.anon']
  const plan = () => prepareInstall({ setup }, ids, 'cpu')
  await install(ids, { voiceUpdate: (await plan()).update })
  const role = await characters.get('anon')
  expect(role.forms[0].voice.sharedSovits).toBe('v5turbo')
  expect(role.forms[0].voice.sovitsWeights).toBeFalsy()
  role.forms[0].voice.defaultReference.text = '我的台词'
  await characters.save(role)
  voice('anon', '新参考')
  const next = await plan()
  expect(next.replace).toBeTruthy()
  await install(ids, { voiceUpdate: next.update })
  const current = await characters.get('anon')
  expect(current.forms[0].voice.defaultReference.text).toBe('我的台词')
  await expect(setup.removeVoice(ids[0], role.revision)).rejects.toMatchObject({
    problem: { code: 'revision_conflict' }
  })
  await setup.removeVoice(ids[0], current.revision)
  expect((await characters.get('anon')).forms[0].voice.defaultReference.text).toBe('我的台词')
  expect((await setup.installations())['gsv.v5turbo']).toBeTruthy()
})
test('卸载没有修改的语音包只清除它绑定的配置', async () => {
  const { setup, characters, install } = await fixture()
  const ids = ['voice.anon']
  const plan = await prepareInstall({ setup }, ids, 'cpu')
  await install(ids, { voiceUpdate: plan.update })
  await setup.removeVoice(ids[0], (await characters.get('anon')).revision)
  expect((await characters.get('anon')).forms[0].voice).toBeNull()
  expect((await setup.installations())['gsv.v5turbo']).toBeTruthy()
})

test('另一角色排队，重复提交复用同一任务，执行前跳过已安装的共享版本', async () => {
  const { setup } = await fixture()
  const first = { kind: 'download', managed: true, selection: ['gsv.v5turbo'] }
  const second = { ...first, selection: ['gsv.v5turbo', 'voice.soyo'] }
  const a = await setup.createPlan(first)
  const b = await setup.createPlan(second)
  let release
  const wait = new Promise((resolve) => {
    release = resolve
  })
  const fetch = setup.transport
  setup.transport = async (...args) => {
    await wait
    return fetch(...args)
  }
  try {
    await setup.start(a.id)
    expect((await setup.start(b.id)).status).toBe('queued')
    expect((await setup.createPlan(second)).id).toBe(b.id)
  } finally {
    release()
  }
  await expect.poll(async () => (await setup.getJob(b.id)).status).toBe('succeeded')
  expect((await setup.installations())['gsv.v5turbo'].jobId).toBe(a.id)
})
