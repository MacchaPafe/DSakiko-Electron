/** @typedef {{minimum:number, maximum:number, capabilities:string[]}} DeviceProtocol 业务协议独立于应用版本、签名用途和邀请编码。 */
export const deviceProtocol = Object.freeze({
  minimum: 1,
  maximum: 1,
  capabilities: Object.freeze([
    'chat',
    'live2d',
    'model-manifest',
    'story-mode',
    'offline-stage',
    'offline-history',
    'submission-receipt',
    'stage-directory',
    'conditional-text',
    'event-probe',
    'guide-window',
    'event-takeover'
  ])
})

/** @param {DeviceProtocol} client 手机声明。 @param {DeviceProtocol} [server] 电脑支持范围。 @returns {object} 只启用双方明确支持的能力。 */
export function selectProtocol(client, server = deviceProtocol) {
  if (
    !client ||
    !Number.isSafeInteger(client.minimum) ||
    !Number.isSafeInteger(client.maximum) ||
    client.minimum < 1 ||
    client.minimum > client.maximum ||
    !Array.isArray(client.capabilities) ||
    !client.capabilities.every((name) => typeof name === 'string')
  )
    return { error: 'invalid_protocol' }
  if (client.maximum < server.minimum) return { error: 'update_client' }
  if (client.minimum > server.maximum) return { error: 'update_desktop' }
  return {
    minimum: server.minimum,
    maximum: server.maximum,
    version: Math.min(server.maximum, client.maximum),
    capabilities: server.capabilities.filter((name) => client.capabilities.includes(name))
  }
}
