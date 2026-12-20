import { createPublicKey } from 'node:crypto'
import { compareVersion } from '../../shared/contracts/update-versions.js'
import { verifyAndroidIndex } from './android-index.js'

const repo = 'MacchaPafe/DSakiko-Electron'
const releases = 'https://github.com/' + repo + '/releases'
const cdn = 'https://updates.dsakiko.com/android'
const github = 'https://raw.githubusercontent.com/' + repo + '/refs/heads/update-index/android'

// 与 Android 客户端构建时使用的 ANDROID_INDEX_PUBLIC_KEY 一致，不能由下载源指定。
const publicKey = createPublicKey({
  format: 'der',
  type: 'spki',
  key: Buffer.from(
    'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAwtLO3xS0OScnIJpLIDL60gy1R6J/Xpj3nNgYGkx0SEvrO+QJ2wKHPqeT8VIYGLspd368ONkbE5rsDTmyzmNb6fpjbo86HQHPY1pZ6OMClbBl75XEA7b5oxYfcRv0GXzQ4gA884S9ZUCmhm36UmCHCqtNiLuAqpN9NQCRN0VPI8YlfAVcLLkSWKlbcbIYLDXSf5Zv6tPhUoUxxCPPAVmY7Q63k37s0hvuBMY/qF75+2V7SgRMtjj+v1QwC4RTZsRWpawnbn5fqizLSzHhhfdq7u0kJfKovd10REy39EVLUUN+RlNOtRQUK5wbbiylIN36Zc7zkhlBAv5HeECjoH0hIyvi1jhw1pM0xUHi0r2sDuEafCRKdHi7V2L/ysxxJ61u5VN/GPf/2GsEolF/WfaKgvO+Lv7Nkn9hIIindMLv0vWnANghBfzvxXS5VMfo1X3LHGx+y7YuBnUmFbo/btJT1apgQuYPrPC/jEf7gj7u40fmJKqPc6lhS655tEohGITHAgMBAAE=',
    'base64'
  )
})

/** @typedef {{version:string,beta:boolean,url:string,page:string}} AndroidPackage 仅公开发布的安装包。 */
/** @typedef {{packages:AndroidPackage[],releases:string,problem:boolean}} AndroidDownloads 空列表且无错误表示尚未发布。 */

async function readIndex(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 128 * 1024) throw Error('Android 索引过大。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function readChannel(channel, transport, key) {
  let problem = false
  for (const source of [cdn, github]) {
    try {
      const response = await transport(source + '/' + channel + '/index.json', {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status !== 404) problem = true
        continue
      }
      const info = verifyAndroidIndex(await readIndex(response), channel, key)
      if (info.smokeOnly !== false) throw Error('未通过发布检查。')
      // 只用已验签的版本号拼装固定地址，不跟随索引内的外部链接。
      const version = info.versionName
      const tag = 'android-v' + version
      const base =
        source === cdn ? cdn + '/' + channel + '/' + version : releases + '/download/' + tag
      return {
        version,
        beta: version.includes('-beta.'),
        url: base + '/DSakiko-' + version + '.apk',
        page: releases + '/tag/' + tag
      }
    } catch {
      problem = true
    }
  }
  if (problem) throw Error('无法确认 Android 版本。')
  return null
}

/** @param {typeof fetch} transport 桌面网络请求。 @param {import('node:crypto').KeyObject} key 验签公钥。 @returns {Promise<AndroidDownloads>} 稳定版优先，只额外提供更新的测试版。 */
export async function androidDownloads(transport, key = publicKey) {
  const channels = await Promise.allSettled(
    ['stable', 'beta'].map((channel) => readChannel(channel, transport, key))
  )
  const packages = []
  for (const result of channels) {
    if (result.status !== 'fulfilled' || !result.value) continue
    const item = result.value
    // 正式发布会同时写入两个渠道。镜像尚未同步时也只展示一份稳定版。
    if (!packages.length) packages.push(item)
    else if (compareVersion(item.version, packages[0].version) > 0) {
      if (item.beta) packages.push(item)
      else packages[0] = item
    }
  }
  return { releases, packages, problem: channels.some((result) => result.status === 'rejected') }
}
