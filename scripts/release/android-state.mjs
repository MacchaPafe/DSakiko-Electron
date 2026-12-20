import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareVersion,
  deleteObject,
  getObject,
  json,
  listObjects,
  putObject,
  releaseVersion,
  required
} from './storage.mjs'

export const candidateLife = 30 * 86400000
const ledgerKey = 'android/published.json'
const candidatePattern = /^[1-9]\d{0,19}-[1-9]\d{0,9}$/
const codePrefix = 'android/version-codes/'

/** @param {string} id Actions 运行与尝试编号。 @returns {string} 验证后的独立目录。 */
export function candidatePrefix(id) {
  if (!candidatePattern.test(id)) throw Error('Android 候选编号应为运行编号-尝试次数。')
  return 'android/candidates/' + id + '/'
}

/** @param {string} version 安装版本。 @returns {string[]} 允许发布的渠道。 */
export function channelsFor(version) {
  return releaseVersion(version).includes('-') ? ['beta'] : ['stable', 'beta']
}

/** @param {string} work 工作目录。 @returns {Promise<object>} Android 独立的发布记录。 */
export async function readLedger(work) {
  const file = join(work, 'published.json')
  if (!(await getObject(ledgerKey, file))) return { schema: 1, latest: null, pending: null }
  const ledger = await json(file)
  if (ledger.schema !== 1) throw Error('未知 Android 发布记录格式。')
  for (const record of [ledger.latest, ledger.pending]) {
    if (record === null) continue
    candidatePrefix(record.id)
    releaseVersion(record.versionName)
    if (
      !Number.isSafeInteger(record.versionCode) ||
      record.versionCode < 1 ||
      !/^[a-f0-9]{64}$/.test(record.sha256)
    )
      throw Error('Android 发布记录不完整。')
  }
  return ledger
}

/** @param {string} work 工作目录。 @param {object} ledger 发布前后的恢复点。 */
export async function writeLedger(work, ledger) {
  const file = join(work, 'published.json')
  await writeFile(file, JSON.stringify(ledger))
  await putObject(ledgerKey, file, false)
}

/** @param {object} ledger 发布状态。 @param {object} info 签名索引。 @returns {'resume'|'start'|'done'} 本次发布动作。 */
export function publishAction(ledger, info) {
  if (info.smokeOnly) throw Error('冒烟候选不能发布。')
  const current = ledger.pending ?? ledger.latest
  if (current?.id === info.candidateId) {
    for (const key of ['versionCode', 'versionName', 'sha256']) {
      if (current[key] !== info[key]) throw Error('候选与发布记录不一致。')
    }
    return ledger.pending ? 'resume' : 'done'
  }
  if (ledger.pending) throw Error('请先重试未完成的 Android 候选 ' + ledger.pending.id)
  if (
    current &&
    (compareVersion(info.versionName, current.versionName) <= 0 ||
      info.versionCode <= current.versionCode)
  )
    throw Error('Android 版本名和版本码都必须高于已发布版本。')
  return 'start'
}

/** @param {string} work 工作目录。 @param {string} id 候选编号。 @param {string} version 用户输入的版本。 */
export async function reserveCode(work, id, version) {
  candidatePrefix(id)
  releaseVersion(version)
  const ledger = await readLedger(work)
  if (ledger.pending) throw Error('请先恢复未完成的发布 ' + ledger.pending.id)
  if (ledger.latest && compareVersion(version, ledger.latest.versionName) <= 0)
    throw Error('版本必须高于已发布版本。')
  const props = await readFile('android/version.properties', 'utf8')
  let last = Math.max(
    Number(props.match(/^versionCode=(\d+)\r?$/m)?.[1]),
    ledger.latest?.versionCode ?? 0
  )
  // 永久保留小型编号记录。即使构建失败、重跑或清理候选，也不会重用已发出的编号。
  for (const { Key } of listObjects(codePrefix)) {
    const match = /^android\/version-codes\/(\d+)\.json$/.exec(Key)
    if (!match) throw Error('版本码记录路径异常。')
    last = Math.max(last, Number(match[1]))
  }
  const code = last + 1
  if (!Number.isSafeInteger(code) || code < 1 || code > 2100000000)
    throw Error('Android 版本码越界。')
  const file = join(work, 'reservation.json')
  await writeFile(file, JSON.stringify({ id, version, code }))
  await putObject(codePrefix + code + '.json', file)
  await appendFile(required('GITHUB_ENV'), 'ANDROID_VERSION_CODE=' + code + '\n')
  console.log('Android', version, 'versionCode', code)
}

/** @param {object[]} objects R2 对象。 @param {string|undefined} pending 正在发布的编号。 @param {number} now 当前时间。 @returns {string[]} 仅回收整组已到期的候选。 */
export function expiredObjects(objects, pending, now) {
  const groups = new Map()
  for (const { Key, LastModified } of objects) {
    const match =
      /^android\/candidates\/(\d+-\d+)\/(index\.json|beta\.json|stable\.json|qr\.png|DSakiko-[\d.]+(?:-beta\.\d+)?\.apk)$/.exec(
        Key
      )
    if (!match || !candidatePattern.test(match[1])) throw Error('意外的候选路径，停止回收。')
    const time = Date.parse(LastModified)
    if (!Number.isFinite(time)) throw Error('对象时间无效。')
    const id = match[1]
    const group = groups.get(id) ?? { last: 0, keys: [] }
    group.last = Math.max(group.last, time)
    group.keys.push(Key)
    groups.set(id, group)
  }
  const expired = []
  for (const [id, group] of groups)
    if (id !== pending && now - group.last >= candidateLife) expired.push(...group.keys)
  return expired
}

/** @param {string} work 工作目录。 @param {boolean} apply 确认删除。 */
export async function cleanup(work, apply) {
  const ledger = await readLedger(work)
  const expired = expiredObjects(listObjects('android/candidates/'), ledger.pending?.id, Date.now())
  console.log(apply ? '回收 Android 候选' : '预览 Android 候选回收', expired)
  if (apply) for (const key of expired) deleteObject(key)
}
