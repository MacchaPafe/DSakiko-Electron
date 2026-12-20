/** @typedef {{id:string, displayName:string, outfit?:{formId:string,modelId:string,source?:{kind:string,id:string}}}} ReplayActor 仅记录身份，不持有资源。 */

function previousOutfit(slot, role) {
  if (slot.outfit) return slot.outfit
  let key
  try {
    key = JSON.parse(slot.outfitKey ?? 'null')
  } catch {
    // 旧版或外部存档可能只有模型引用。
  }
  const assetId = slot.presentation?.model?.id ?? slot.presentation?.model?.externalModel
  const form =
    role?.forms.find((f) => f.id === key?.[0]) ??
    role?.forms.find((f) => assetId && f.models.some((m) => m.presentation?.model?.id === assetId))
  const model =
    form?.models.find((m) => m.id === key?.[1]) ??
    form?.models.find((m) => assetId && m.presentation?.model?.id === assetId)
  const formId = form?.id ?? key?.[0]
  const modelId = model?.id ?? key?.[1]
  if (!formId || !modelId) return
  const outfit = { formId, modelId }
  if (model?.source?.kind && model.source.id)
    outfit.source = { kind: model.source.kind, id: model.source.id }
  return outfit
}

/** @param {object} scene 当前演出或旧版快照。 @param {Map|null} roles 剧场角色目录。 @returns {{version:number,slots:ReplayActor[]}} 存档仅保留姓名与剧场服装身份。 */
export function replayIdentity(scene, roles) {
  const slots = scene.slots.map((slot) => {
    const actor = { id: slot.id, displayName: slot.displayName ?? null }
    const outfit = roles && previousOutfit(slot, roles.get(slot.id))
    if (outfit) actor.outfit = outfit
    return actor
  })
  return { version: 2, slots }
}

/** @param {object} chat 对话。 @param {object} characters 角色目录。 @returns {Promise<Map|null>} 单人回放不需要历史服装。 */
export async function replayRoles(chat, characters) {
  if (chat.mode !== 'scripted-dialogue') return null
  return new Map(
    await Promise.all(chat.characterIds.map(async (id) => [id, await characters.get(id)]))
  )
}

/** @param {object} chat 待迁移副本。 @param {object} characters 角色目录。 @returns {Promise<boolean>} 是否需要提交新版本。 */
export async function upgradeReplayScenes(chat, characters) {
  const old = chat.turns.filter(
    (t) =>
      t.meta?.replayScene &&
      (t.meta.replayScene.version !== 2 ||
        t.meta.replayScene.slots.some((slot) => slot.presentation))
  )
  if (!old.length) return false
  const roles = await replayRoles(chat, characters)
  for (const t of old) t.meta.replayScene = replayIdentity(t.meta.replayScene, roles)
  return true
}

/** @param {object} chat 剧场。 @param {ReplayActor[]} slots 历史演员。 @param {Map} roles 已安装服装。 @returns {object} 缺失时使用当前选择，不修改剧场。 */
export function replaySelections(chat, slots, roles) {
  const selections = { ...chat.meta.settings.characters }
  for (const { id, outfit } of slots) {
    if (!outfit) continue
    const form = roles.get(id)?.forms.find((f) => f.id === outfit.formId)
    const model =
      form?.models.find((m) => m.id === outfit.modelId) ??
      form?.models.find(
        (m) =>
          outfit.source && m.source?.kind === outfit.source.kind && m.source.id === outfit.source.id
      )
    if (model) selections[id] = { formId: form.id, modelOverrides: { [form.id]: model.id } }
  }
  return {
    ...chat,
    meta: { ...chat.meta, settings: { ...chat.meta.settings, characters: selections } }
  }
}
