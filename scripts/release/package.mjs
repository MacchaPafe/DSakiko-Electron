import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { download, json, releaseVersion, required } from './storage.mjs'

const version = releaseVersion(process.argv[2])
if (Buffer.from(required('DSAKIKO_SPARKLE_PUBLIC_KEY'), 'base64').length !== 32)
  throw new Error('Sparkle 公钥应为 32 字节公钥的 Base64。')
if (Buffer.from(required('DSAKIKO_WINDOWS_UPDATE_PUBLIC_KEY'), 'base64').length !== 44)
  throw new Error('Windows 公钥应为 Ed25519 SPKI DER 的 Base64。')
required('DSAKIKO_UPDATE_CDN_URL')
const packageInfo = await json('package.json')
packageInfo.version = version
await writeFile('package.json', JSON.stringify(packageInfo, null, 2) + '\n')

const destination = 'resources/builtin-characters'
const base = required('DSAKIKO_BUILTIN_CHARACTERS_URL')
await mkdir(join(destination, 'archives'), { recursive: true })
await download(new URL('manifest.json', base), join(destination, 'manifest.json'))
const manifest = await json(join(destination, 'manifest.json'))
for (const character of ['sakiko', 'anon', 'soyo']) {
  const file = `archives/${character}.tar.gz`
  if (!manifest.characters?.some((item) => item.id === character && item.archive === file))
    throw new Error(`内置角色清单没有登记 ${file}。`)
  await download(new URL(file, base), join(destination, file))
}
