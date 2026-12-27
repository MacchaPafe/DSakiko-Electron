import { configuredVoice, missingVoiceMaterials } from '../../shared/reply-voice.js'
import { turboPreference, usesTurbo } from '../../shared/turbo-voice.js'
import { inspectSovits } from './gsv-components.js'
import { matchesTurboPackage } from './turbo-recommendation.js'

/** 只检查本架构实际用到的文件。完整权重不依赖 LoRA 的底模。 */
export async function availableWeights(assets, resources, model, shared = false) {
  if (!model) return false
  const { architecture, lora } = model
  const files = resources?.versions?.[architecture]
  const needed = []
  if (lora || shared) needed.push(files?.baseSovits)
  if (['v4', 'v5turbo'].includes(architecture)) needed.push(files?.vocoder)
  if (['v2Pro', 'v2ProPlus'].includes(architecture)) needed.push(files?.speakerEncoder)
  return readable(assets, needed)
}

async function readable(assets, refs) {
  try {
    for (const ref of refs) {
      if (!ref?.id) return false
      await assets.localPath(ref)
    }
    return true
  } catch {
    return false
  }
}

export function modelGroup(version) {
  return version === 'v2Pro' ? 'v2ProPlus' : version
}

/** 采用的共享模型是运行时选择，不把全局权重的资源引用写进角色。 */
export function wantsTurbo(role, settings, record) {
  if (role.voiceMode) return role.voiceMode === 'v5turbo'
  return usesTurbo(
    settings,
    role.id,
    !configuredVoice(role)?.sovitsWeights || matchesTurboPackage(record, role.id, role)
  )
}

/** @typedef {{id:string,name:string,formId:string,active:boolean,current:string|null,backup:string|null,unknown:boolean}} VoiceDependency */

/** 按人格分析当前与备用方案。关闭回复的角色也可能需要保留模型。 */
export async function voiceDependencies(setup, installed, settings) {
  const result = []
  const resources = settings.speechStartup.gptSovits.resources
  const turbo = await availableWeights(setup.assets, resources, { architecture: 'v5turbo' }, true)
  for (const { id, name } of await setup.characters.list()) {
    const role = await setup.characters.get(id)
    for (const form of role?.forms ?? []) {
      const voice = configuredVoice(form)
      if (!voice) continue
      let model = null
      if (voice.sovitsWeights) {
        const file = await setup.assets.localPath(voice.sovitsWeights).catch(() => null)
        if (file) model = await inspectSovits(file).catch(() => null)
      }
      const original = modelGroup(model?.architecture)
      const reference = voice.defaultReference
      const materials =
        !missingVoiceMaterials({ ...voice, sharedSovits: 'v5turbo' }).length &&
        (await readable(setup.assets, [voice.gptWeights, reference?.audio]))
      const available = materials && (await availableWeights(setup.assets, resources, model))
      const preferred = wantsTurbo(
        { ...form, formId: form.id, id },
        settings,
        installed[form.voicePackageId]
      )
      const selected = preferred && turbo && materials
      const current = selected ? 'v5turbo' : original
      const desired =
        preferred || (!original && voice.sharedSovits === 'v5turbo') ? 'v5turbo' : original
      result.push({
        id,
        name,
        formId: form.id,
        label: role.forms.length > 1 ? name + '（' + (form.displayName || form.id) + '）' : name,
        active: !!form.voice && form.replyVoiceEnabled !== false,
        revision: role.revision,
        preference: turboPreference(settings, id),
        current: current ?? null,
        desired: desired ?? null,
        ready: selected || available,
        backup: selected && available && original !== 'v5turbo' ? original : null,
        original: original ?? null,
        unknown: !!voice.sovitsWeights && !model
      })
    }
  }
  return result
}

/** 仅当原方案经过校验时才能告知用户可回退。不为自定义声音擅自启用共享模型。 */
export function removalEffects(dependencies, version) {
  return dependencies.flatMap((item) => {
    let effect
    if (item.current === version) effect = item.backup ? 'fallback' : 'unavailable'
    else if (item.original === version) effect = item.backup ? 'backup' : 'configured'
    else if (item.unknown) effect = 'unknown'
    else if (item.desired === version) effect = 'preferred'
    else return []
    return [{ ...item, effect }]
  })
}
