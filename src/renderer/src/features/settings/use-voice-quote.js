/** 常规安装覆盖所有匹配人格，手动补齐模型只取该人格的权重，不动参考录音。 */
export function voiceSelection(review, replace = false, mode) {
  const preferred = review.model?.recommended ? 'v5turbo' : 'original'
  let conflict = false
  const forms = review.forms.map((form) => {
    const selected = mode ?? form.mode ?? preferred
    const items = []
    for (const change of form.changes) {
      if (mode && change.key !== 'sovitsWeights') continue
      if (selected === 'v5turbo' && change.key === 'sovitsWeights') continue
      if (change.modified) {
        conflict = true
        if (!replace) continue
      }
      items.push({ key: change.key, before: change.before })
    }
    return { id: form.id, mode: selected, items }
  })
  return {
    conflict,
    update: {
      id: review.id,
      characterId: review.characterId,
      contentId: review.contentId,
      mode: mode ?? preferred,
      forms
    }
  }
}

/** 保留和覆盖分别报价，提交时仍校验快照，防止确认期间的编辑被覆盖。 */
export async function prepareInstall(client, ids, accelerator, formId, mode) {
  const [id] = ids
  if (!id.startsWith('voice.')) {
    const catalog = await client.setup.getCatalog({ selection: ids, managed: true, accelerator })
    return { bytes: catalog.selectionDownloadBytes, accelerator: catalog.accelerator }
  }
  const review = await client.setup.reviewVoiceUpdate(id, formId ?? null, false)
  async function price(update) {
    const quote = await client.setup.quoteVoiceUpdate(update, accelerator)
    return {
      bytes: quote.additionalBytes ?? quote.bytes,
      shared: quote.sharedBytes,
      accelerator,
      update: { ...update, quote: quote.token }
    }
  }
  const { conflict, update } = voiceSelection(review, false, mode)
  if (!conflict) return price(update)
  const replace = await price(voiceSelection(review, true, mode).update)
  try {
    return { ...(await price(update)), replace }
  } catch (problem) {
    if (problem.code !== 'invalid_voice_selection') throw problem
    return { unavailable: true, replace }
  }
}
