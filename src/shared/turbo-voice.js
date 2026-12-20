/** @typedef {'auto'|'enabled'|'disabled'} TurboPreference 用户明确开关优先于语音包建议。 */

/** @param {object} settings 全局设置。 @param {string} id 本地角色。 @returns {TurboPreference} */
export function turboPreference(settings, id) {
  if (settings.v5TurboDisabledCharacters?.includes(id)) return 'disabled'
  if (settings.v5TurboCharacters?.includes(id)) return 'enabled'
  return 'auto'
}

/** @param {object} settings 全局设置。 @returns {boolean} 两份共享权重都已登记。 */
export function turboAvailable(settings) {
  const files = settings.speechStartup?.gptSovits?.resources?.versions?.v5turbo
  return Boolean(files?.baseSovits && files.vocoder)
}

/** @param {object} settings 全局设置。 @param {string} id 角色。 @param {boolean} recommended 当前形态符合包内推荐。 @returns {boolean} */
export function usesTurbo(settings, id, recommended) {
  const preference = turboPreference(settings, id)
  return (
    preference === 'enabled' || (preference === 'auto' && recommended && turboAvailable(settings))
  )
}

/** @param {object} settings 最新设置。 @param {Array<{characterId:string,enabled:boolean|null}>} choices 用户改过的选项。 @returns {object} 同时更新两个互斥列表，未操作的角色继续跟随推荐。 */
export function turboPatch(settings, choices) {
  const on = new Set(settings.v5TurboCharacters)
  const off = new Set(settings.v5TurboDisabledCharacters)
  for (const { characterId, enabled } of choices) {
    on.delete(characterId)
    off.delete(characterId)
    if (enabled) on.add(characterId)
    else if (enabled === false) off.add(characterId)
  }
  return { v5TurboCharacters: [...on], v5TurboDisabledCharacters: [...off] }
}
