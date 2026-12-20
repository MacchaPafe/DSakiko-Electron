import { useEffect, useState } from 'react'

export function requiredMaterial(change, turbo) {
  if (!change.missing || change.removed) return false
  return (
    ['gptWeights', 'defaultReference'].includes(change.key) ||
    (!turbo && change.key === 'sovitsWeights')
  )
}

export function initialMaterials(review, turbo) {
  const selected = {}
  for (const form of review.forms) {
    selected[form.id] = Object.fromEntries(
      form.changes.map((change) => [
        change.key,
        requiredMaterial(change, turbo) ||
          (!change.modified && (!turbo || change.key !== 'sovitsWeights'))
      ])
    )
  }
  return selected
}

/** 只显示与当前整组选项对应的报价。过期响应既不更新大小也不能用于开始下载。 */
export function useVoiceQuote(client, review, selection, changes, accelerator) {
  const [result, setResult] = useState(null)
  const model = review?.model
  const turbo = changes[model?.characterId] ?? model?.recommended ?? false
  let request = null
  if (review) {
    const update = {
      id: review.id,
      characterId: review.characterId,
      contentId: review.contentId,
      mode: turbo ? 'v5turbo' : 'original',
      forms: review.forms.map((form) => ({
        id: form.id,
        items: form.changes
          .filter((item) => selection[form.id]?.[item.key] || requiredMaterial(item, turbo))
          .map(({ key, before }) => ({ key, before }))
      }))
    }
    if (
      model &&
      turbo !== (model.before !== 'disabled') &&
      (model.available || Object.hasOwn(changes, model.characterId))
    ) {
      update.turboChoice = {
        characterId: model.characterId,
        packageId: model.packageId,
        contentId: model.contentId,
        before: model.before,
        enabled: turbo
      }
    }
    request = JSON.stringify(update)
  }
  useEffect(() => {
    if (!request) return
    let active = true
    const timer = setTimeout(() => {
      client.setup
        .quoteVoiceUpdate(JSON.parse(request), accelerator)
        .then((quote) => {
          if (active) setResult({ request, quote })
        })
        .catch((error) => {
          if (active) setResult({ request, error: error.message })
        })
    }, 60)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [request, client, accelerator])
  const current = request && result?.request === request ? result : null
  const update = request && JSON.parse(request)
  const empty =
    update &&
    !update.turboChoice &&
    !update.forms.some((form) => form.items.length) &&
    !current?.quote?.bytes
  return { turbo, update, empty, quote: current?.quote, error: current?.error }
}
