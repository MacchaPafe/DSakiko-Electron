import { useEffect, useState } from 'react'

/** @param {object} flow 会话控制器。 @param {object} state 当前快照。 @param {boolean} offline 预览期间不得向电脑写入。 */
export function useLookUndo(flow, state, offline) {
  const [undoLook, setUndoLook] = useState(null)
  useEffect(() => {
    if (!undoLook) return
    const timer = setTimeout(() => setUndoLook(null), 6000)
    return () => clearTimeout(timer)
  }, [undoLook])
  function undoOutfit(actorId, formId, oldModel, nextId) {
    setUndoLook({ target: state.target, label: '已更换服装', actorId, formId, oldModel, nextId })
  }
  function undoBackground(oldAsset, next) {
    setUndoLook({ target: state.target, label: '已更换背景', oldAsset, nextId: next?.id })
  }
  async function restoreLook() {
    const current = flow.getSnapshot()
    if (!undoLook || current.target !== undoLook.target || offline) return
    setUndoLook(null)
    const { actorId, formId, oldModel, nextId, oldAsset } = undoLook
    const settings = current.snapshot?.chat.meta.settings
    const changed = '当前外观已变更，无法撤销。'
    try {
      if (oldModel) {
        const actor = settings?.characters[actorId]
        if (current.target.chatId) {
          if (actor?.formId !== formId || actor.modelOverrides?.[formId] !== nextId)
            throw Error(changed)
        } else if (
          current.draftOutfit?.model.id !== nextId ||
          current.draftOutfit.formId !== formId
        )
          throw Error(changed)
        await flow.chooseOutfit(formId, oldModel, actorId, true)
      } else {
        const value = current.target.chatId
          ? settings?.presentation.background
          : current.draftBackground
        if (value?.id !== nextId) throw Error(changed)
        await flow.chooseBackground(oldAsset ?? null)
      }
    } catch (error) {
      if (flow.getSnapshot().target === state.target) flow.update({ problem: error.message })
    }
  }

  return { undoLook, undoOutfit, undoBackground, restoreLook }
}
