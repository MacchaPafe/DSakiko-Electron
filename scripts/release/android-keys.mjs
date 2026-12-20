import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仅在仓库外创建新目录，不打印口令、不覆盖已有身份，也不执行网络操作。
const target = process.argv[2]
if (!target) throw Error('请指定仓库外尚不存在的密钥目录。')
const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const dir = join(await realpath(dirname(resolve(target))), basename(resolve(target)))
if (dir === root || dir.startsWith(root + sep)) throw Error('请将密钥保存在仓库外。')
process.umask(0o077)
await mkdir(dir, { mode: 0o700 })
const password = randomBytes(32).toString('hex')
const alias = 'dsakiko'
const file = join(dir, 'release.p12')
const store = [
  '-keystore',
  file,
  '-storetype',
  'PKCS12',
  '-alias',
  alias,
  '-storepass:env',
  'STORE_PASS'
]
const options = { env: { ...process.env, STORE_PASS: password } }
await writeFile(join(dir, 'password'), password)
execFileSync(
  'keytool',
  [
    '-genkeypair',
    ...store,
    '-dname',
    'CN=DSakiko Android',
    '-keyalg',
    'RSA',
    '-keysize',
    '3072',
    '-validity',
    '15000'
  ],
  options
)
const cert = execFileSync('keytool', ['-exportcert', ...store], options)
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
await writeFile(join(dir, 'index.pem'), privateKey.export({ format: 'pem', type: 'pkcs8' }))
await writeFile(
  join(dir, 'public.env'),
  [
    'ANDROID_SIGNER_SHA256=' + createHash('sha256').update(cert).digest('hex'),
    'ANDROID_INDEX_PUBLIC_KEY=' +
      publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    ''
  ].join('\n')
)
console.log('已创建独立 APK 密钥与索引密钥。请加密备份整个目录，按 docs/releasing.md 配置仓库。')
