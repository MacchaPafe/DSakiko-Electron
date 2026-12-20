import { stageModelKey } from '../../performance/stage-layout.js'

/**
 * 旧电脑或未重新同步的离线包可能仍带有历史模型。只用当前包中唯一匹配的正面动作；
 * 历史时标和成员路径不能直接套给另一个模型。完整版回退由新后端的动作目录完成。
 * @param {object} materials 回放材料。
 * @param {object} current 当前实时舞台。
 * @param {object} surface 当前人物画布。
 * @returns {object} 仅对这次播放有效的材料。
 */
export function alignSoloReplay(materials, current, surface) {
  const actor = current?.slots?.[0]
  const saved = materials.scene?.slots?.[0]
  if (
    !actor ||
    !saved ||
    actor.id !== saved.id ||
    current.slots.length !== 1 ||
    stageModelKey(actor.presentation) === stageModelKey(saved.presentation)
  )
    return materials
  const scene = { ...current, slots: [{ ...actor, displayName: saved.displayName }] }
  const entries = new Map()
  if (surface?.adapter?.version === 'v3') {
    for (const entry of Object.values(surface.motionGroups ?? {}).flat()) {
      if (!entry.File || /_[LR]\.motion3\.json$/iu.test(entry.File)) continue
      const id =
        entry.LogicalId ??
        entry.File.split('/')
          .at(-1)
          .replace(/(?:_C)?\.motion3\.json$/iu, '')
      if (!entries.has(id) || entries.get(id)?.File === entry.File) entries.set(id, entry)
      else entries.set(id, null)
    }
  }
  const expressions = surface?.model?.internalModel?.motionManager?.expressionManager
  const guides = materials.guides.map((guide) => {
    const id = guide.performance?.motion
    const entry = entries.get(id)
    const expression = guide.performance?.expression
    const plan = {
      ...guide.resolvedPerformance,
      motion: entry ? { id, entry, member: entry.File } : null,
      expression:
        surface?.adapter?.version === 'v3' &&
        expression &&
        expression !== 'auto' &&
        expressions?.getExpressionIndex?.(expression) >= 0
          ? { id: expression }
          : null
    }
    delete plan.motionCues
    return { ...guide, motionDurationMs: 0, resolvedPerformance: plan }
  })
  return { scene, guides }
}
