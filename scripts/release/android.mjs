import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { putObject, required } from './storage.mjs'
import { candidatePrefix, cleanup, reserveCode } from './android-state.mjs'
import { build, candidate } from './android-package.mjs'
import { publish } from './android-publish.mjs'

export { signIndex, verifyIndex } from './android-package.mjs'

async function stage(dir, id) {
  const { info, name, channels } = await candidate(dir, id)
  const prefix = candidatePrefix(id)
  // 最后上传入口，避免手机读到尚未完整上传的候选。
  for (const file of [
    name,
    'qr.png',
    ...channels.map((channel) => channel + '.json'),
    'index.json'
  ])
    await putObject(prefix + file, join(dir, file))
  const base = 'https://updates.dsakiko.com/' + prefix
  const summary = [
    '## Android ' + info.versionName + (info.smokeOnly ? '（仅冒烟，不可发布）' : ' · 待验收'),
    '候选编号 **' +
      id +
      '** · versionCode ' +
      info.versionCode +
      ' · ' +
      (info.size / 1048576).toFixed(1) +
      ' MiB',
    '源提交 ' + info.commit + '  ',
    'SHA-256 ' + info.sha256,
    '[下载签名 APK](' + base + name + ') · [打开二维码](' + base + 'qr.png)',
    '在本机开发者模式下选择「扫码检查候选」。候选保留 30 天。',
    '![候选二维码](' + base + 'qr.png)'
  ]
  await appendFile(required('GITHUB_STEP_SUMMARY'), summary.join('\n\n') + '\n')
}

async function main(op) {
  const work = await mkdtemp(join(tmpdir(), 'android-release-'))
  try {
    if (op === 'cleanup') return await cleanup(work, process.argv[3] === '--apply')
    const id = required('CANDIDATE_ID')
    candidatePrefix(id)
    const dir = join('out', 'android-candidate', id)
    if (op === 'reserve') return await reserveCode(work, id, required('ANDROID_VERSION_NAME'))
    if (op === 'build') return await build(dir, id)
    if (op === 'verify') return await candidate(dir, id)
    if (op === 'stage') return await stage(dir, id)
    if (op === 'publish') return await publish(work, id)
    throw Error('未知 Android 发布操作。')
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv[2])
