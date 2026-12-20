import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { compareVersion, digest, getObject, json, putObject, required } from './storage.mjs'
import { ensureReleaseTag } from './tag.mjs'
import { candidate, indexKey, verifyIndex } from './android-package.mjs'
import {
  candidateLife,
  candidatePrefix,
  channelsFor,
  publishAction,
  readLedger,
  writeLedger
} from './android-state.mjs'

const exec = (cmd, ...args) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()

/** @param {object} run GitHub 的指定运行尝试。 @param {object} info 已签名的候选。 @param {string} branch 默认分支。 */
export function checkRun(run, info, branch) {
  // GitHub 的运行尝试接口可能在工作流路径后附带 @分支。
  const path = '.github/workflows/android-build-candidate.yml'
  if (
    run.id + '-' + run.run_attempt !== info.candidateId ||
    ![path, path + '@' + branch, path + '@refs/heads/' + branch].includes(run.path) ||
    run.event !== 'workflow_dispatch' ||
    run.conclusion !== 'success' ||
    run.head_branch !== branch ||
    run.head_sha !== info.commit
  )
    throw Error('候选必须来自默认分支成功的 Android 构建，且与签名提交一致。')
}

async function loadCandidate(work, id) {
  const prefix = candidatePrefix(id)
  async function load(file) {
    if (!(await getObject(prefix + file, join(work, file))))
      throw Error('候选文件不存在或已经清理：' + file)
  }
  await load('index.json')
  const info = verifyIndex(await json(join(work, 'index.json')), 'candidate', indexKey())
  if (info.candidateId !== id || info.smokeOnly) throw Error('编号不符或仅用于冒烟测试。')
  for (const channel of channelsFor(info.versionName)) await load(channel + '.json')
  await load('DSakiko-' + info.versionName + '.apk')
  return candidate(work, id)
}

async function githubRelease(work, record, tag, repository) {
  const { file, name, info, channels } = record
  const beta = channels.length === 1
  const gh = (...args) => exec('gh', 'release', ...args, '--repo', repository)
  const view = () => JSON.parse(gh('view', tag, '--json', 'isDraft,isPrerelease,assets'))
  const exists = JSON.parse(gh('list', '--limit', '1000', '--json', 'tagName')).some(
    (item) => item.tagName === tag
  )
  const notes = join(work, 'notes.md')
  if (info.notes) await writeFile(notes, info.notes)
  if (!exists)
    gh(
      'create',
      tag,
      '--verify-tag',
      '--draft',
      '--latest=false',
      '--title',
      '数字小祥 Android ' + info.versionName,
      ...(beta ? ['--prerelease'] : []),
      ...(info.notes ? ['--notes-file', notes] : ['--generate-notes'])
    )
  let release = view()
  if (release.isPrerelease !== beta) throw Error('GitHub 预发布类型与候选不一致。')
  const asset = release.assets.find((item) => item.name === name)
  if (release.isDraft && (!asset || asset.state === 'starter')) {
    gh('upload', tag, file, ...(asset ? ['--clobber'] : []))
    release = view()
  }
  if (release.assets.length !== 1 || release.assets[0].name !== name)
    throw Error('GitHub Release 附件与候选不一致。')
  // 在草稿阶段就读回校验，公开后重试也绝不覆盖不同字节的附件。
  const published = join(work, 'github.apk')
  gh('download', tag, '--pattern', name, '--output', published)
  if ((await digest(published)) !== info.sha256) throw Error('GitHub APK 摘要不符。')
  if (release.isDraft)
    gh(
      'edit',
      tag,
      '--draft=false',
      '--latest=false',
      ...(info.notes ? ['--notes-file', notes] : [])
    )
  if (view().isDraft) throw Error('GitHub Release 仍处于草稿状态。')
}

/** @param {object|null} old 已验证的线上版本。 @param {object} next 本次签名元数据。 */
export function checkAdvance(old, next) {
  if (!old || isDeepStrictEqual(old, next)) return
  if (old.versionCode >= next.versionCode || compareVersion(old.versionName, next.versionName) >= 0)
    throw Error('拒绝降级或覆盖同版本的 Android 安装包。')
}

async function publishIndexes(work, branch, record, ledger, repository, tag) {
  const { info, channels, file, name } = record
  const git = (...args) => exec('git', '-C', branch, ...args)
  const feeds = []
  for (const channel of channels) {
    const key = 'android/' + channel + '/index.json'
    const source = join(work, channel + '.json')
    const next = verifyIndex(await json(source), channel, indexKey())
    const target = join(branch, key)
    const prior = join(work, 'previous-' + channel + '.json')
    for (const path of [target, (await getObject(key, prior)) ? prior : null]) {
      if (path && existsSync(path))
        checkAdvance(verifyIndex(await json(path), channel, indexKey()), next)
    }
    feeds.push({ key, source, target, channel })
  }
  const pending = {
    id: info.candidateId,
    versionName: info.versionName,
    versionCode: info.versionCode,
    sha256: info.sha256
  }
  ensureReleaseTag({ repository, tag, revision: info.commit })
  await writeLedger(work, { ...ledger, pending })
  for (const { channel } of feeds) {
    const key = 'android/' + channel + '/' + info.versionName + '/' + name
    await putObject(key, file)
    const copy = join(work, 'remote.apk')
    if (!(await getObject(key, copy)) || (await digest(copy)) !== info.sha256)
      throw Error('R2 APK 回读失败。')
  }
  await githubRelease(work, record, tag, repository)
  for (const { channel, key, source, target } of feeds) {
    await mkdir(join(branch, 'android', channel), { recursive: true })
    await copyFile(source, target)
    git('add', '--', key)
  }
  if (git('diff', '--cached', '--name-only')) {
    git(
      '-c',
      'user.name=github-actions[bot]',
      '-c',
      'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit',
      '-m',
      tag
    )
    git('push', 'origin', 'HEAD:refs/heads/update-index')
  }
  for (const { key, source } of feeds) {
    await putObject(key, source, false)
    const copy = join(work, 'remote.json')
    if (!(await getObject(key, copy)) || (await digest(copy)) !== (await digest(source)))
      throw Error('R2 索引回读失败。')
  }
  await writeLedger(work, { schema: 1, latest: pending, pending: null })
  console.log('已发布', tag, info.sha256)
}

/** @param {string} work 独立临时目录。 @param {string} id 手动验收的运行尝试。 */
export async function publish(work, id) {
  const repository = required('GITHUB_REPOSITORY')
  const ledger = await readLedger(work)
  const record = await loadCandidate(work, id)
  const { info } = record
  const action = publishAction(ledger, info)
  if (action === 'done') return console.log('该候选已发布。')
  if (action === 'start') {
    if (Date.now() - info.createdAt >= candidateLife || info.createdAt > Date.now() + 300000)
      throw Error('候选已经过期或时间无效。')
    const [run, attempt] = id.split('-')
    const result = exec(
      'gh',
      'api',
      'repos/' + repository + '/actions/runs/' + run + '/attempts/' + attempt
    )
    checkRun(JSON.parse(result), info, required('DEFAULT_BRANCH'))
  }
  const branch = join(work, 'index')
  const ref = 'refs/heads/update-index'
  const remote = exec('git', 'ls-remote', '--heads', 'origin', ref)
  if (remote) exec('git', 'fetch', 'origin', ref)
  exec('git', 'worktree', 'add', '--detach', branch, remote ? 'FETCH_HEAD' : 'HEAD')
  try {
    if (!remote) exec('git', '-C', branch, 'switch', '--orphan', 'update-index')
    await publishIndexes(work, branch, record, ledger, repository, 'android-v' + info.versionName)
  } finally {
    exec('git', 'worktree', 'remove', '--force', branch)
  }
}
