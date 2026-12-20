import { execFileSync } from 'node:child_process'
import { createPublicKey, sign, verify } from 'node:crypto'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { digest, json, required, releaseVersion } from './storage.mjs'

import { candidatePrefix, channelsFor } from './android-state.mjs'

const application = 'org.dsakiko.android'
const versionPattern = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/

const exec = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim()
/** @returns {object} 对应应用内置索引公钥的验证密钥。 */
export const indexKey = () =>
  createPublicKey({
    key: Buffer.from(required('ANDROID_INDEX_PUBLIC_KEY'), 'base64'),
    format: 'der',
    type: 'spki'
  })

/** @param {object} data 渠道索引。 @param {string} key PEM 私钥。 @returns {object} 包含原始签名字节。 */
export function signIndex(data, key) {
  const bytes = Buffer.from(JSON.stringify(data))
  return {
    payload: bytes.toString('base64'),
    signature: sign('RSA-SHA256', bytes, key).toString('base64')
  }
}

/** @param {object} envelope 待验证索引。 @param {string} channel 目标渠道。 @param {object} key 公钥。 @returns {object} 校验后才可使用的元数据。 */
export function verifyIndex(envelope, channel, key) {
  const bytes = Buffer.from(envelope.payload, 'base64')
  if (!verify('RSA-SHA256', bytes, key, Buffer.from(envelope.signature, 'base64')))
    throw Error('Android 索引签名不匹配。')
  const data = JSON.parse(bytes)
  if (
    data.package !== application ||
    data.schema !== 1 ||
    data.channel !== channel ||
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
  if (channel === 'candidate') {
    candidatePrefix(data.candidateId)
    if (
      typeof data.smokeOnly !== 'boolean' ||
      !Number.isSafeInteger(data.createdAt) ||
      typeof data.notes !== 'string'
    )
      throw Error('候选元数据缺失。')
  }
  return data
}

async function inspect(file) {
  const details = exec('apksigner', 'verify', '--print-certs', file)
  const signers = new Set(
    [
      ...details.matchAll(
        /(?:^Signer #\d+|^V[0-9.]+ Signer:) certificate SHA-256 digest: ([a-f0-9]+)/gm
      )
    ].map((m) => m[1])
  )
  const [signer] = signers
  if (
    signers.size !== 1 ||
    signer !== required('ANDROID_SIGNER_SHA256').toLowerCase() ||
    details.includes('Signer #2')
  )
    throw Error('Android 安装包签名身份不符。')
  const meta = exec('aapt', 'dump', 'badging', file).match(
    /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/
  )
  if (!meta || meta[1] !== application || !versionPattern.test(meta[3]))
    throw Error('Android 安装包标识或版本错误。')
  return {
    package: meta[1],
    versionName: meta[3],
    versionCode: Number(meta[2]),
    sha256: await digest(file),
    size: (await stat(file)).size
  }
}

async function releaseNotes(version) {
  const file = 'docs/release-notes/android/' + version + '.md'
  let notes = ''
  try {
    notes = (await readFile(file, 'utf8')).trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (Buffer.byteLength(notes) > 32000) throw Error('版本说明过长。')
  return notes
}

async function makeQR(id, file) {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { QRCodeSVG } = await import('qrcode.react')
  const { default: sharp } = await import('sharp')
  const svg = renderToStaticMarkup(
    createElement(QRCodeSVG, { value: id, size: 290, marginSize: 4, level: 'M' })
  )
  await sharp(Buffer.from(svg)).png().toFile(file)
}

/** @param {string} dir 候选输出目录。 @param {string} id Actions 尝试编号。 */
export async function build(dir, id) {
  const source = 'android/app/build/outputs/apk/release/app-release.apk'
  const info = await inspect(source)
  const version = releaseVersion(required('ANDROID_VERSION_NAME'))
  if (info.versionName !== version || info.versionCode !== Number(required('ANDROID_VERSION_CODE')))
    throw Error('安装包与候选版本不一致。')
  const commit = exec('git', 'rev-parse', 'HEAD')
  const smokeOnly = required('ANDROID_SMOKE_ONLY')
  if (!['true', 'false'].includes(smokeOnly)) throw Error('请指定是否仅用于冒烟测试。')
  const record = {
    schema: 1,
    ...info,
    candidateId: id,
    commit,
    notes: await releaseNotes(version),
    createdAt: Date.now(),
    smokeOnly: smokeOnly === 'true'
  }
  const key = indexKey()
  const privateKey = required('ANDROID_INDEX_PRIVATE_KEY')
  await mkdir(dir, { recursive: true })
  await copyFile(source, join(dir, 'DSakiko-' + version + '.apk'))
  await makeQR(id, join(dir, 'qr.png'))
  const channels = record.smokeOnly ? [] : channelsFor(version)
  for (const channel of [...channels, 'candidate']) {
    const envelope = signIndex({ ...record, channel }, privateKey)
    verifyIndex(envelope, channel, key)
    const file = channel === 'candidate' ? 'index.json' : channel + '.json'
    await writeFile(join(dir, file), JSON.stringify(envelope))
  }
  console.log('已验证 APK', info)
}

/** @param {string} dir 候选目录。 @param {string} id 验收编号。 @returns {Promise<object>} 签名 APK 与各渠道签名快照。 */
export async function candidate(dir, id) {
  const key = indexKey()
  const info = verifyIndex(await json(join(dir, 'index.json')), 'candidate', key)
  if (info.candidateId !== id) throw Error('候选编号与签名不符。')
  const name = 'DSakiko-' + info.versionName + '.apk'
  const file = join(dir, name)
  for (const [field, value] of Object.entries(await inspect(file)))
    if (info[field] !== value) throw Error('验收结果与签名包不符。')
  const channels = info.smokeOnly ? [] : channelsFor(info.versionName)
  for (const channel of channels) {
    const data = verifyIndex(await json(join(dir, channel + '.json')), channel, key)
    for (const field of Object.keys(info))
      if (field !== 'channel' && data[field] !== info[field]) throw Error('渠道候选不一致。')
  }
  return { info, file, name, channels }
}
