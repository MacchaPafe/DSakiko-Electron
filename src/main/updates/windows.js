import { createPublicKey, verify } from 'node:crypto'
import updaterPackage from 'electron-updater'
import { failure, requireValue } from '../../backend/core/support.js'
import { compareVersion } from '../../shared/contracts/update-versions.js'

const { NsisUpdater, Provider } = updaterPackage
const limit = 1024 * 1024

/** @param {object} envelope 签名和原始 JSON 的 Base64 编码。 @param {string} publicKey SPKI 公钥。 @returns {object} 验签后的更新清单。 */
export function verifyWindowsUpdate(envelope, publicKey) {
  requireValue(
    typeof envelope?.payload === 'string' && typeof envelope?.signature === 'string',
    'update_signature_invalid',
    '更新清单缺少签名。'
  )
  const payload = Buffer.from(envelope.payload, 'base64')
  const signature = Buffer.from(envelope.signature, 'base64')
  const key = createPublicKey({
    key: Buffer.from(publicKey, 'base64'),
    format: 'der',
    type: 'spki'
  })
  requireValue(
    key.asymmetricKeyType === 'ed25519' && verify(null, payload, key, signature),
    'update_signature_invalid',
    '更新清单签名无效。'
  )
  const metadata = JSON.parse(payload.toString('utf8'))
  requireValue(
    typeof metadata.version === 'string' &&
      Array.isArray(metadata.files) &&
      metadata.files.length === 1,
    'update_manifest_invalid',
    '更新清单格式有误。'
  )
  const [file] = metadata.files
  requireValue(
    typeof file?.url === 'string' &&
      typeof file.sha512 === 'string' &&
      Buffer.from(file.sha512, 'base64').length === 64 &&
      Number.isSafeInteger(file.size) &&
      file.size > 0,
    'update_manifest_invalid',
    '安装器校验信息有误。'
  )
  const url = new URL(file.url)
  requireValue(
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) &&
      !url.username &&
      !url.password &&
      url.pathname.endsWith('.exe'),
    'update_manifest_invalid',
    '安装器地址有误。'
  )
  return metadata
}

class SignedProvider extends Provider {
  constructor(options, _updater, runtimeOptions) {
    super({ ...runtimeOptions, isUseMultipleRangeRequest: false })
    this.options = options
  }

  async getLatestVersion() {
    const response = await fetch(this.options.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(20000)
    })
    if (response.status === 404) {
      await response.body?.cancel()
      throw failure('update_feed_missing', '无法读取更新清单（HTTP 404）。')
    }
    requireValue(
      response.ok && response.body,
      'update_fetch_failed',
      `无法读取更新清单（HTTP ${response.status}）。`
    )
    const parts = []
    let size = 0
    for await (const bytes of response.body) {
      size += bytes.length
      requireValue(size <= limit, 'update_manifest_invalid', '更新清单超出大小限制。')
      parts.push(bytes)
    }
    const update = verifyWindowsUpdate(
      JSON.parse(Buffer.concat(parts).toString('utf8')),
      this.options.publicKey
    )
    const floor = this.options.minimumVersion
    requireValue(
      !floor || compareVersion(update.version, floor) >= 0,
      'update_mirror_behind',
      `GitHub 暂未提供 ${floor} 或更高版本。`
    )
    return update
  }

  resolveFiles(info) {
    return info.files.map((file) => ({ url: new URL(file.url), info: file }))
  }
}

/** @param {string} url 签名清单地址。 @param {string} publicKey 内置 Windows 更新公钥。 @param {string} [minimumVersion] 镜像必须提供的最低版本。 @returns {import('electron-updater').NsisUpdater} 当前来源的更新器。 */
export function createWindowsUpdater(url, publicKey, minimumVersion) {
  const updater = new NsisUpdater({
    provider: 'custom',
    updateProvider: SignedProvider,
    url,
    publicKey,
    minimumVersion
  })
  updater.autoInstallOnAppQuit = false
  updater.autoDownload = true
  updater.allowDowngrade = false
  updater.disableWebInstaller = true
  return updater
}
