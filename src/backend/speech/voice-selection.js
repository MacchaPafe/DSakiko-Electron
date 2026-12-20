import { turboPreference } from '../../shared/turbo-voice.js'
import { availableWeights, wantsTurbo } from '../setup/voice-models.js'

/** 仅在合成快照中绑定共享权重。卸载后没有备用权重的角色保持配置，暂停合成。 */
export async function selectVoice(role, settings, assets, installations) {
  if (!role.voice) return role
  const resources = settings.speechStartup?.gptSovits?.resources
  const original = role.voice.sovitsWeights ? role : { ...role, voice: null }
  if (turboPreference(settings, role.id) === 'disabled' || !resources?.versions?.v5turbo)
    return original
  const record =
    role.voicePackageId && installations && turboPreference(settings, role.id) === 'auto'
      ? (await installations())[role.voicePackageId]
      : null
  if (
    !wantsTurbo(role, settings, record) ||
    !(await availableWeights(assets, resources, { architecture: 'v5turbo' }, true))
  )
    return original
  return { ...role, voice: { ...role.voice, sovitsWeights: resources.versions.v5turbo.baseSovits } }
}
