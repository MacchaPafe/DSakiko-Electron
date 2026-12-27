/** 面向用户的版本名称只来自已检测或已发布的架构。 */
export function voiceVersion(id) {
  const labels = {
    v1: 'V1',
    v2: 'V2',
    v2Pro: 'V2 Pro',
    v2ProPlus: 'V2 Pro Plus',
    v4: 'V4',
    v5turbo: 'V5 Turbo'
  }
  return Object.hasOwn(labels, id) ? labels[id] : null
}
