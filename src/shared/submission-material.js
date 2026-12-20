/** @param {unknown} value 参与受理核对的原始材料。 @returns {string} 跨端一致的键顺序，兼容已有回执。 */
export function orderedJson(value) {
  function order(item) {
    if (Array.isArray(item)) return item.map(order)
    if (item && typeof item === 'object') {
      // 递归对普通对象的键名排序，确保语义相同但键顺序不同的对象算出相同的哈希。
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, order(item[key])])
      )
    }
    return item
  }
  return JSON.stringify(order(value)) ?? 'null'
}
