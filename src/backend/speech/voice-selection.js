import { turboAvailable, turboPreference } from '../../shared/turbo-voice.js'
import { matchesTurboPackage } from '../setup/turbo-recommendation.js'

/**
 * @param {object} role 一次合成使用的角色快照。
 * @param {object} settings 当前全局设置。 @param {object} assets 资源库。
 * @param {Function} [installations] 仅自动选择时按需读取安装记录。
 * @returns {Promise<object>} 仅覆盖临时声学权重。卸载或离线时继续使用角色原始材料。
 */
export async function selectVoice(role, settings, assets, installations) {
  if (!role.voice || !turboAvailable(settings)) return role
  const preference = turboPreference(settings, role.id)
  if (preference === 'disabled') return role
  if (preference === 'auto') {
    if (!role.voicePackageId || !installations) return role
    const record = (await installations())[role.voicePackageId]
    if (!matchesTurboPackage(record, role.id, role)) return role
  }
  const files = settings.speechStartup.gptSovits.resources.versions.v5turbo
  try {
    await Promise.all([assets.localPath(files.baseSovits), assets.localPath(files.vocoder)])
    return { ...role, voice: { ...role.voice, sovitsWeights: files.baseSovits } }
  } catch {
    return role
  }
}
