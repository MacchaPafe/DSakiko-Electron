// 自定义路径可能包含租户、量化或部署信息，只裁去认识的供应商和家族前缀。
function familyLabel(id) {
  const local = id.replace(/^(openai|deepseek|anthropic|google|qwen|mistralai|meta-llama)\//i, '')
  return local.replace(/^gpt-/i, 'GPT-').replace(/^deepseek-/i, 'DeepSeek-')
}

function shortLabel(id) {
  return familyLabel(id)
    .replace(/^DeepSeek-flash\b/i, 'Flash')
    .replace(/^DeepSeek-pro\b/i, 'Pro')
}

/** @param {Array<{id:string,name:string,models:Array<{id:string}>}>} connections 所有可选连接，含临时连接。
 * @returns {object[]} 选项始终提交原始二元组，仅展示名逐级消歧。 */
export function modelOptions(connections) {
  const names = new Set()
  const duplicated = new Set()
  for (const connection of connections) {
    if (names.has(connection.name)) duplicated.add(connection.name)
    names.add(connection.name)
  }
  const options = connections.flatMap(({ id, name, models, temporary }) => {
    const group = duplicated.has(name) ? name + ' · ' + id : name
    return models.map(({ id: modelId }) => {
      const short = shortLabel(modelId)
      const family = familyLabel(modelId)
      const prefix = temporary ? '临时 · ' : ''
      return {
        value: JSON.stringify({ connectionId: id, modelId }),
        label: modelId,
        group,
        keywords: [short, family],
        display: prefix + short,
        prefix
      }
    })
  })
  for (const expand of [(o) => o.keywords[1], (o) => o.label, (o) => o.label + ' · ' + o.group]) {
    const count = new Map()
    for (const { display } of options) count.set(display, (count.get(display) ?? 0) + 1)
    for (const option of options)
      if (count.get(option.display) > 1) option.display = option.prefix + expand(option)
  }
  return options
}
