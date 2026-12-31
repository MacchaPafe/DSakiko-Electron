import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { URL } from 'node:url'
import { sparkleBuilderConfig } from 'electron-sparkle-updater/builder'

const macBuild =
  process.argv.includes('--mac') ||
  (!process.argv.includes('--win') && process.platform === 'darwin')
const url = process.env.DSAKIKO_UPDATE_CDN_URL || 'https://updates.dsakiko.com/'
const sparkle = macBuild
  ? sparkleBuilderConfig({
      feedUrl: new URL('stable/macos-arm64/appcast.xml', url).href,
      publicEdKey: process.env.DSAKIKO_SPARKLE_PUBLIC_KEY || undefined,
      deltaHistory: 6,
      localizations: ['en', 'zh_CN']
    })
  : null

// 同一工作区可能已有 APK 或安卓前端构建，桌面发行包只带实际使用的四个入口。
const desktopFiles = [
  'out/main/**',
  'out/preload/**',
  'out/renderer/**',
  'out/web/**',
  'package.json',
  '!**/node_modules/**/*.map',
  '!**/node_modules/**/*.d.{ts,mts,cts}',
  '!**/node_modules/zod/src/**',
  '!**/node_modules/ai/docs/**'
]

export default {
  extends: './electron-builder.yml',
  directories: { output: process.env.DSAKIKO_BUILD_OUTPUT || 'dist' },
  files: [...desktopFiles, '!**/node_modules/electron-sparkle-updater/native/**'],
  win: {
    verifyUpdateCodeSignature: false,
    publish: { provider: 'generic', url, useMultipleRangeRequest: false }
  },
  ...(sparkle && {
    // 桥接和框架须先进入包，签名交给 Builder 逐层处理以保留现有 entitlements。
    files: [
      ...desktopFiles,
      ...sparkle.files,
      '!**/node_modules/electron-sparkle-updater/native/src/**',
      '!**/node_modules/electron-sparkle-updater/native/scripts/**',
      '!**/node_modules/electron-sparkle-updater/native/patches/**'
    ],
    extraFiles: sparkle.extraFiles,
    asarUnpack: sparkle.asarUnpack,
    dmg: { ...sparkle.dmg },
    mac: {
      identity: '-',
      forceCodeSigning: true,
      hardenedRuntime: false,
      notarize: false,
      // 非 Mach-O 资源由外层包签名覆盖。单独签这些资源会写入 Sparkle 差分不支持的扩展属性。
      signIgnore: '\\.(?:asar|bin|car|dat|gz|icns|nib|pak|pickle|png|strings)$',
      target: ['dmg', 'zip'],
      publish: null,
      artifactName: 'dsakiko-next-${version}-macos-${arch}.${ext}',
      ...(process.env.DSAKIKO_MAC_BUILD_NUMBER && {
        bundleVersion: process.env.DSAKIKO_MAC_BUILD_NUMBER
      }),
      extendInfo: {
        ...sparkle.mac.extendInfo,
        SURequireSignedFeed: true,
        SUVerifyUpdateBeforeExtraction: true,
        ...(new URL(url).protocol === 'http:' && {
          NSAppTransportSecurity: { NSAllowsLocalNetworking: true }
        })
      }
    },
    afterSign({ electronPlatformName, appOutDir }) {
      if (electronPlatformName !== 'darwin') return
      const app = readdirSync(appOutDir).find((name) => name.endsWith('.app'))
      if (!app) throw new Error('无法验证 macOS 应用签名。')
      const appPath = join(appOutDir, app)
      execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], {
        stdio: 'inherit'
      })
      const attributes = execFileSync('xattr', ['-r', appPath], { encoding: 'utf8' })
      if (/com\.apple\.cs\./.test(attributes))
        throw new Error('应用包含文件级代码签名扩展属性，Sparkle 无法生成差分。')
    }
  })
}
