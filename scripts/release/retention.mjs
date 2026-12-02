import { load } from 'cheerio'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { compareVersion, digest, getObject, head, putObject, releaseVersion } from './storage.mjs'

export const channels = ['stable', 'beta']
export const graceMs = 7 * 24 * 60 * 60 * 1000
const releaseNumber = '(\\d+\\.\\d+\\.\\d+(?:-beta\\.\\d+)?)'
const macAsset = new RegExp(
  `^assets/macos-arm64/${releaseNumber}/dsakiko-(?:next-)?\\1-macos-arm64\\.(zip|dmg)$`
)
const deltaAsset = new RegExp(
  `^assets/macos-arm64/${releaseNumber}/dsakiko-\\1-macos-arm64-from-\\d+\\.(delta)$`
)
const windowsAsset = new RegExp(
  `^assets/windows-x64/dsakiko-(?:next-)?${releaseNumber}-windows-x64-setup\\.(exe(?:\\.blockmap)?)$`
)
const legacyBetaVersions = new Set(['0.1.0-beta.1', '0.1.0-beta.2', '0.1.0-beta.3'])

/** @param {string} key 对象键。 @returns {{version: string, kind: string, name: string}|null} 发布资产身份。 */
export function releaseAsset(key) {
  const match = macAsset.exec(key) ?? deltaAsset.exec(key) ?? windowsAsset.exec(key)
  if (!match) return null
  return { version: releaseVersion(match[1]), kind: match[2], name: key.split('/').at(-1) }
}

/** @param {string} value 已签名索引中的 URL。 @param {string} base CDN 根路径。 @returns {string|null} 同一 CDN 上的对象键。 */
export function cdnKey(value, base) {
  const url = new URL(value)
  const root = new URL(base)
  if (url.origin !== root.origin) return null
  if (
    !url.pathname.startsWith(root.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error(`CDN 文件地址不在发布目录内 ${value}。`)
  const key = decodeURIComponent(url.pathname.slice(root.pathname.length))
  if (!releaseAsset(key)) throw new Error(`索引包含未知的 CDN 资产 ${key}。`)
  return key
}

/** @param {string} xml macOS 签名索引。 @returns {{version: string, urls: string[], target: string}} 更新目标和归档、差分引用。 */
export function readAppcast(xml) {
  const $ = load(xml, { xml: true })
  const channel = $('rss > channel')
  const items = channel.children('item')
  if (channel.length !== 1 || !items.length) throw new Error('无效的 macOS 更新索引。')
  const versions = new Map()
  const urls = []
  let target
  for (const item of items.toArray()) {
    const node = $(item)
    const version = releaseVersion(node.children().filter('sparkle\\:shortVersionString').text())
    const archive = node.children('enclosure')
    if (archive.length !== 1 || versions.has(version)) throw new Error('macOS 更新条目不完整。')
    const url = archive.attr('url')
    if (!url) throw new Error('macOS 更新条目缺少完整包地址。')
    if (!target || compareVersion(version, target) > 0) target = version
    versions.set(version, url)
    for (const file of node.find('enclosure').toArray()) {
      if (!file.attribs.url) throw new Error('macOS 更新索引缺少差分地址。')
      urls.push(file.attribs.url)
    }
  }
  return { version: target, urls, target: versions.get(target) }
}

/** @param {string} xml 待签名的索引。 @param {(url: string) => string} resolveUrl 镜像地址转换。 @returns {string} 仅更新归档与差分地址的索引，保留日志正文中的链接。 */
export function mapEnclosureUrls(xml, resolveUrl) {
  const $ = load(xml, { xml: true })
  let changed = false
  for (const file of $('rss > channel > item enclosure[url]').toArray()) {
    const url = file.attribs.url
    const next = resolveUrl(url)
    if (url !== next) {
      $(file).attr('url', next)
      changed = true
    }
  }
  return changed ? $.xml() : xml
}

/** @param {string} source Windows 签名索引。 @returns {{version: string, target: string}} 更新目标及安装器地址。 */
export function readWindowsIndex(source) {
  const envelope = JSON.parse(source)
  if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string')
    throw new Error('无效的 Windows 更新索引。')
  const { version, files } = JSON.parse(Buffer.from(envelope.payload, 'base64'))
  if (!Array.isArray(files) || files.length !== 1 || !files[0]?.url)
    throw new Error('Windows 更新索引缺少安装器。')
  return { version: releaseVersion(version), target: files[0].url }
}

export function indexPaths(channel) {
  return [`${channel}/macos-arm64/appcast.xml`, `${channel}/windows-x64/update.json`]
}

export function checksum(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** @returns {Promise<object>} 迁移旧账本时，从实际在线的两端索引恢复渠道目标。 */
export async function readExistingChannels(work) {
  const result = {}
  for (const channel of channels) {
    const paths = indexPaths(channel)
    const sources = await Promise.all(
      paths.map(async (key, i) => {
        const file = join(work, `existing-${channel}-${i}`)
        return (await getObject(key, file)) ? await readFile(file, 'utf8') : null
      })
    )
    if (sources.every((source) => source === null)) {
      result[channel] = null
      continue
    }
    if (sources.some((source) => source === null))
      throw new Error(`${channel} 渠道的更新索引不完整。`)
    const mac = readAppcast(sources[0])
    const windows = readWindowsIndex(sources[1])
    if (mac.version !== windows.version) throw new Error(`${channel} 渠道的目标版本不一致。`)
    result[channel] = { version: mac.version, hashes: sources.map(checksum) }
  }
  return result
}

/** @returns {object} 同次提交发布账本、频道版本和完整包退役时间。 */
export function commitRelease(ledger, record, candidate, now) {
  const nextChannels = { ...ledger.channels }
  const retired = { ...ledger.retired }
  for (const channel of record.beta ? ['beta'] : channels) {
    function hashesFor(mirror) {
      return indexPaths(channel).map((key) => {
        const entry = record.indices.find((index) => index.mirror === mirror && index.path === key)
        if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256))
          throw new Error(`候选缺少 ${mirror} 索引 ${key}。`)
        return entry.sha256
      })
    }
    nextChannels[channel] = {
      version: record.version,
      hashes: hashesFor('cdn'),
      githubHashes: hashesFor('github')
    }
  }
  const live = new Set(
    Object.values(nextChannels)
      .filter(Boolean)
      .map(({ version }) => version)
  )
  for (const channel of Object.values(ledger.channels)) {
    if (channel && !live.has(channel.version)) retired[channel.version] ??= now
  }
  for (const version of live) delete retired[version]
  return {
    latest: {
      candidate,
      version: record.version,
      build: record.build,
      zip: record.zip,
      zipHash: record.zipHash
    },
    channels: nextChannels,
    retired,
    ...((record.resetBetaHistory || ledger.betaReset) && {
      betaReset: record.resetBetaHistory ? candidate : ledger.betaReset
    })
  }
}

export function isLegacyBeta(version, ledger) {
  return Boolean(ledger.betaReset && legacyBetaVersions.has(version))
}

/** @returns {(version: string) => Promise<Map<string, string>|null>} 每版只查询一次已发布的 GitHub 附件。 */
export function githubArchives(repository, token = process.env.GH_TOKEN, transport = fetch) {
  const cache = new Map()
  async function lookup(version) {
    const response = await transport(
      `https://api.github.com/repos/${repository}/releases/tags/desktop-v${releaseVersion(version)}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          ...(token && { Authorization: `Bearer ${token}` })
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      }
    )
    if (response.status === 404) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok) throw new Error(`GitHub 归档查询失败（HTTP ${response.status}）。`)
    const data = await response.json()
    if (data.tag_name !== `desktop-v${version}` || data.draft || !Array.isArray(data.assets))
      throw new Error(`GitHub 归档 ${version} 尚未完整发布。`)
    return new Map(data.assets.map(({ name, digest }) => [name, digest]))
  }
  return (version) => {
    if (!cache.has(version)) cache.set(version, lookup(version))
    return cache.get(version)
  }
}

/** @returns {Promise<string>} 完整包位置变化后保留原差分边，签名由调用方重新生成。 */
export async function relocateHistoricalZips(xml, base, active, archiveBase, archive) {
  const replacements = new Map()
  for (const url of new Set(readAppcast(xml).urls)) {
    const key = cdnKey(url, base)
    if (!key) continue
    const asset = releaseAsset(key)
    if (asset.kind !== 'zip' || active.has(asset.version)) continue
    const hash = head(key)?.Metadata?.sha256
    const mirror = await archive(asset.version).catch((error) => {
      console.warn(error.message)
      return null
    })
    if (!hash || mirror?.get(asset.name) !== `sha256:${hash}`) {
      console.warn(`继续保留未核验 GitHub 副本的 R2 归档 ${key}。`)
      continue
    }
    replacements.set(url, archiveBase(asset.version) + asset.name)
  }
  return mapEnclosureUrls(xml, (url) => replacements.get(url) ?? url)
}

/** @returns {Promise<void>} 即使回收了大对象，版本化 URL 仍只能用于原来的字节。 */
export async function reserveAsset(work, key, file) {
  const { version, name } = releaseAsset(key)
  const reservation = join(work, 'asset-reservation.json')
  await writeFile(reservation, JSON.stringify({ key, sha256: await digest(file) }))
  await putObject(`release-versions/${version}/${name}.json`, reservation)
}
