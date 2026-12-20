import { verify } from 'node:crypto'

export const application = 'org.dsakiko.android'
export const versionPattern = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/

/** @param {object} envelope 待验证索引。 @param {string} channel 目标渠道。 @param {object} key 公钥。 @returns {object} 校验后才可使用的元数据。 */
export function verifyAndroidIndex(envelope, channel, key) {
  const bytes = Buffer.from(envelope.payload, 'base64')
  if (!verify('RSA-SHA256', bytes, key, Buffer.from(envelope.signature, 'base64')))
    throw Error('Android 索引签名不匹配。')
  const data = JSON.parse(bytes)
  if (
    data.package !== application ||
    data.schema !== 1 ||
    data.channel !== channel ||
    typeof data.versionName !== 'string' ||
    !versionPattern.test(data.versionName) ||
    (channel === 'stable' && data.versionName.includes('-')) ||
    !Number.isSafeInteger(data.versionCode) ||
    data.versionCode <= 0 ||
    data.versionCode > 2100000000 ||
    !/^[a-f0-9]{64}$/.test(data.sha256) ||
    !Number.isSafeInteger(data.size) ||
    data.size < 1 ||
    data.size > 536870912 ||
    !/^[a-f0-9]{40}$/.test(data.commit)
  )
    throw Error('Android 版本信息不合法。')
  return data
}
