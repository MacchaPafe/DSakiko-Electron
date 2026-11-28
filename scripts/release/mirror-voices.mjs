import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { digest, download, head, json, putObject } from './storage.mjs'

const base =
  'https://www.modelscope.cn/datasets/Jerry4787/custom-gsv-model/resolve/master/character-voices/'
const prefix = 'models/character-voices/'
const work = await mkdtemp(join(tmpdir(), 'dsakiko-voice-mirror-'))
try {
  const manifest = join(work, 'release.json')
  await download(new URL('release.json', base), manifest)
  const release = await json(manifest)
  if (
    release.packageId !== 'character-voices' ||
    release.schemaVersion !== 1 ||
    !Array.isArray(release.files)
  )
    throw new Error('角色音色清单格式有误。')
  for (const item of release.files) {
    const segments = item.path.split('/')
    if (
      !['sakiko', 'anon', 'soyo'].includes(segments[0]) ||
      segments.some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === '.' || part === '..') ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    )
      throw new Error('角色音色资源路径或校验值有误。')
    const key = prefix + 'objects/' + item.sha256
    if (head(key)?.Metadata?.sha256 === item.sha256) continue
    const file = join(work, item.path)
    await mkdir(dirname(file), { recursive: true })
    await download(new URL(segments.map(encodeURIComponent).join('/'), base), file)
    if ((await digest(file)) !== item.sha256) throw new Error(`角色音色校验失败 ${item.path}。`)
    await putObject(key, file)
    await rm(file)
  }
  await putObject(prefix + 'release.json', manifest, false)
} finally {
  await rm(work, { recursive: true, force: true })
}
