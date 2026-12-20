import { configuredVoice } from '../../shared/reply-voice.js'
import { turboPreference } from '../../shared/turbo-voice.js'

// 首批 1.1.0 在推荐字段之前发布。仅认已试听的完整文件清单，不按角色名或版本号猜测。
const firstPackages = new Map([
  ['voice.anon', '68596faca2cea2376cf3a3f7a05d14741925d33f88ffb1636731b8fb8de08f2a'],
  ['voice.soyo', '5eab5422815ac99b1b746e71a180b92110a0ee92ec834617705f727d563a7fc3'],
  ['voice.sakiko', 'c9cdcb30399474bca6e99ab13537665d13595e4b98cc430f5f745da94cf14cf6']
])

/** @param {object} record 正在审核或已经安装的语音包。 @returns {boolean} 推荐模型与兼容用的必需架构分开。 */
export function recommendsTurbo(record) {
  if (
    record?.voiceDefinition?.architecture === 'v5turbo' &&
    Object.values(record.voiceDefinition.forms).some((form) => form.sharedSovits)
  )
    return true
  const model = record?.voiceDefinition?.recommendedArchitecture
  if (model != null) return model === 'v5turbo'
  return Boolean(record?.contentId && firstPackages.get(record.id) === record.contentId)
}

/** @param {object} record 安装记录。 @param {string} id 本地角色。 @param {object} form 当前人格的配置或能力快照。 @returns {boolean} */
export function matchesTurboPackage(record, id, form) {
  // 仅扫描到相同文件的本地导入不代表用户选择了推荐包。手动替换权重后也不再自动覆盖。
  if (!record?.jobId && !record?.reviewed) return false
  if (
    record.status !== 'ready' ||
    record.characterId !== id ||
    form.voicePackageId !== record.id ||
    !recommendsTurbo(record)
  )
    return false
  const forms = record.voiceDefinition?.forms
  const formId = form.formId ?? form.id
  if (record.appliedFormIds && !record.appliedFormIds.includes(formId)) return false
  const expected = forms?.[formId] ?? forms?.default
  const voice = configuredVoice(form)
  const weights = record.appliedWeights?.[formId]
  if (weights)
    return Boolean(
      voice?.gptWeights?.id &&
      voice.gptWeights.id === weights.gpt &&
      (voice.sovitsWeights?.id ?? null) === weights.sovits
    )
  return Boolean(
    expected &&
    voice?.gptWeights?.id &&
    voice.gptWeights.id === expected.gptWeights?.id &&
    voice.sovitsWeights?.id === expected.sovitsWeights?.id
  )
}

/** @param {object} role 角色。 @param {object} record 语音包。 @param {object} settings 全局设置。 @returns {object} 核对页快照，供下载完成时比对。 */
export function turboOption(role, record, settings) {
  return {
    characterId: role.id,
    name: role.name,
    packageId: record.id,
    contentId: record.contentId,
    before: turboPreference(settings, role.id)
  }
}

/** @param {object} record 已安装包。 @param {object} role 角色。 @returns {boolean} 至少一套已绑定的语音适用。 */
export function hasTurboForm(record, role) {
  return role.forms.some((form) => matchesTurboPackage(record, role.id, form))
}

/** @param {object} choice 任务选择。 @param {object} item 最新目标。 @returns {boolean} 避免把旧任务的选择套用到其他角色或版本。 */
export function matchesChoice(choice, item) {
  return (
    typeof choice?.enabled === 'boolean' &&
    choice.characterId === item.characterId &&
    choice.packageId === item.packageId &&
    choice.contentId === item.contentId
  )
}
