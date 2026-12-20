import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** @param {string} key 环境变量名。 @returns {string} 非空部署配置。 */
export function required(key) {
  const value = process.env[key]
  if (!value) throw new Error(`缺少 ${key}。`)
  return value
}

export { compareVersion, releaseVersion } from '../../src/shared/contracts/update-versions.js'

/** @param {string} file 文件路径。 @param {string} algorithm 哈希算法。 @param {'hex'|'base64'} encoding 输出格式。 @returns {Promise<string>} 文件校验值。 */
export async function digest(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

/** @param {string} url 下载地址。 @param {string} file 目标文件。 @param {boolean} optional 404 时能否跳过。 @returns {Promise<boolean>} 是否下载了文件。 */
export async function download(url, file, optional = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20 * 60 * 1000) })
  if (optional && response.status === 404) return false
  if (!response.ok || !response.body) throw new Error(`下载失败（${response.status}）${url}`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file))
  return true
}

function s3(command, key, args = []) {
  return execFileSync(
    'aws',
    [
      's3api',
      command,
      '--endpoint-url',
      required('R2_ENDPOINT'),
      '--bucket',
      required('R2_BUCKET'),
      ...(key === null ? [] : ['--key', key]),
      ...args
    ],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
  )
}

/** @param {string} key 对象路径。 @returns {object|null} 对象元数据。 */
export function head(key) {
  try {
    return JSON.parse(s3('head-object', key))
  } catch (error) {
    if (/\b404\b|Not Found/i.test(error.stderr ?? '')) return null
    throw error
  }
}

/** @param {string} key 对象路径。 @param {string} file 本地目标地址。 @returns {Promise<boolean>} 是否找到对象。 */
export async function getObject(key, file) {
  if (!head(key)) return false
  s3('get-object', key, [file])
  return true
}

/** @param {string} key 对象路径。 @param {string} file 本地文件。 @param {boolean} immutable 带版本的对象是否必须保持不可变。 @returns {Promise<void>} 上传完成。 */
export async function putObject(key, file, immutable = true) {
  const checksum = await digest(file)
  const types = { '.json': 'application/json', '.xml': 'application/xml', '.png': 'image/png' }
  const contentType = types[extname(file)] ?? 'application/octet-stream'
  const put = (condition) =>
    s3('put-object', key, [
      '--body',
      file,
      '--content-type',
      contentType,
      '--cache-control',
      immutable ? 'public, max-age=31536000, immutable' : 'no-store',
      '--metadata',
      `sha256=${checksum}`,
      ...condition
    ])
  if (!immutable) {
    put([])
    return
  }
  const previous = head(key)
  if (previous?.Metadata?.sha256 === checksum) return
  if (previous) throw new Error(`已有不同内容的发布文件 ${key}，请使用新的版本号。`)
  try {
    put(['--if-none-match', '*'])
  } catch (error) {
    if (head(key)?.Metadata?.sha256 !== checksum) throw error
  }
}

/** @param {string} file JSON 文件。 @returns {Promise<object>} 解析结果。 */
export async function json(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

/** @param {string} prefix 受管对象前缀。 @returns {object[]} 分页合并后的对象列表。 */
export function listObjects(prefix) {
  return JSON.parse(s3('list-objects-v2', null, ['--prefix', prefix])).Contents ?? []
}

/** @param {string} key 已通过回收计划核对的对象键。 */
export function deleteObject(key) {
  s3('delete-object', key)
}
