/**
 * @param {object} role 一次合成使用的角色快照。
 * @param {object} settings 当前全局设置。 @param {object} assets 资源库。
 * @returns {Promise<object>} 仅覆盖临时声学权重。卸载或离线时继续使用角色原始材料。
 */
export async function selectVoice(role, settings, assets) {
  if (!role.voice || !settings.v5TurboCharacters?.includes(role.id)) return role
  const files = settings.speechStartup?.gptSovits.resources.versions.v5turbo
  if (!files?.baseSovits || !files.vocoder) return role
  try {
    await Promise.all([assets.localPath(files.baseSovits), assets.localPath(files.vocoder)])
    return { ...role, voice: { ...role.voice, sovitsWeights: files.baseSovits } }
  } catch {
    return role
  }
}
