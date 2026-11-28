import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** @param {string} key 环境变量名。 @returns {string} 非空部署配置。 */
export function required(key) {
  const value = process.env[key]
  if (!value) throw new Error(`缺少 ${key}。`)
  return value
}

/** @param {string} version 可发布的正式版或预发布版本号。 @returns {string} 校验后的版本号。 */
export function releaseVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.test(version ?? ''))
    throw new Error('版本号应形如 0.1.0 或 0.1.0-beta.1。')
  return version
}

/** @param {string} left 待比较版本。 @param {string} right 基准版本。 @returns {number} 版本顺序。 */
export function compareVersion(left, right) {
  const parts = (value) => releaseVersion(value).split(/[-.]/)
  const a = parts(left)
  const b = parts(right)
  for (let i = 0; i < 3; i += 1) {
    const result = Math.sign(Number(a[i]) - Number(b[i]))
    if (result) return result
  }
  if (a.length !== b.length) return b.length - a.length
  return a.length === 3 ? 0 : Math.sign(Number(a[4]) - Number(b[4]))
}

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
      '--key',
      key,
      ...args
    ],
    { encoding: 'utf8' }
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
  const contentType = file.endsWith('.json')
    ? 'application/json'
    : file.endsWith('.xml')
      ? 'application/xml'
      : 'application/octet-stream'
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
