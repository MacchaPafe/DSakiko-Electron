import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { digest, getObject, head, json, putObject, releaseVersion, required } from './storage.mjs'
import { ensureReleaseTag } from './tag.mjs'
import { commitRelease, graceMs, readExistingChannels } from './retention.mjs'

const candidate = process.argv[2]
if (!/^\d+-\d+$/.test(candidate ?? '')) throw new Error('候选编号应形如运行编号-尝试次数。')
const repository = required('GITHUB_REPOSITORY')
const work = await mkdtemp(join(tmpdir(), 'dsakiko-publish-'))

function command(name, args, cwd, allowFailure = false) {
  try {
    return execFileSync(name, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch (error) {
    if (allowFailure) return null
    if (error.stderr) console.error(error.stderr)
    throw error
  }
}

async function getVerified(object, directory) {
  const destination = join(directory, basename(object.path ?? object.name))
  if (!(await getObject(object.key, destination)) || (await digest(destination)) !== object.sha256)
    throw new Error(`候选文件校验失败 ${object.key}。`)
  return destination
}

async function publishGithub(record, artifacts, feeds) {
  const tag = `desktop-v${record.version}`
  const release = command(
    'gh',
    ['release', 'view', tag, '--repo', repository, '--json', 'isDraft,assets'],
    undefined,
    true
  )
  // 未提供版本日志时沿用 GitHub 自动日志。
  const notesArgs = []
  if (record.releaseNotes) {
    const notesFile = join(work, 'release-notes.md')
    await writeFile(notesFile, record.releaseNotes)
    notesArgs.push('--notes-file', notesFile)
  }
  if (!release) {
    command('gh', [
      'release',
      'create',
      tag,
      '--repo',
      repository,
      '--verify-tag',
      '--draft',
      ...(record.beta ? ['--prerelease', '--latest=false'] : []),
      '--title',
      `数字小祥 ${record.version}`,
      ...(notesArgs.length ? notesArgs : ['--generate-notes']),
      ...artifacts
    ])
  } else if (JSON.parse(release).isDraft) {
    command('gh', ['release', 'upload', tag, '--repo', repository, '--clobber', ...artifacts])
  } else {
    const assets = JSON.parse(
      command('gh', ['api', `repos/${repository}/releases/tags/${tag}`, '--jq', '.assets'])
    )
    for (const item of record.assets) {
      if (
        !assets.some(
          (entry) => entry.name === item.name && entry.digest === `sha256:${item.sha256}`
        )
      )
        throw new Error(`GitHub 已发布的安装文件与候选不符 ${item.name}。`)
    }
  }
  if (!release || JSON.parse(release).isDraft)
    command('gh', ['release', 'edit', tag, '--repo', repository, '--draft=false', ...notesArgs])

  const refs = 'refs/heads/update-index'
  const branch = join(work, 'index')
  const remote = command('git', ['ls-remote', '--heads', 'origin', refs])
  if (remote) command('git', ['fetch', 'origin', refs])
  command('git', ['worktree', 'add', '--detach', branch, remote ? 'FETCH_HEAD' : 'HEAD'])
  try {
    if (!remote) command('git', ['switch', '--orphan', 'update-index'], branch)
    for (const { metadata, file } of feeds) {
      const destination = join(branch, metadata.path)
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(file, destination)
    }
    command('git', ['add', '-A'], branch)
    if (!command('git', ['status', '--porcelain'], branch)) return
    command(
      'git',
      [
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit',
        '-m',
        `发布 ${record.version} 更新索引`
      ],
      branch
    )
    command('git', ['push', 'origin', `HEAD:${refs}`], branch)
  } finally {
    command('git', ['worktree', 'remove', '--force', branch])
  }
}

try {
  if (head(`candidates/${candidate}/smoke.json`)) throw new Error('冒烟测试候选不能发布。')
  const recordPath = join(work, 'candidate.json')
  if (!(await getObject(`candidates/${candidate}/candidate.json`, recordPath)))
    throw new Error('找不到候选记录。')
  const record = await json(recordPath)
  releaseVersion(record.version)
  if (record.resetBetaHistory && record.version !== '0.1.0-beta.4')
    throw new Error('测试期历史重置仅适用于 0.1.0-beta.4。')
  if (!/^[a-f0-9]{40}$/.test(record.revision)) throw new Error('候选源提交编号有误。')
  for (const entry of record.indices) {
    if (
      !/^(cdn|github)$/.test(entry.mirror) ||
      !/^(stable|beta)\/(?:macos-arm64\/appcast\.xml|windows-x64\/update\.json)$/.test(entry.path)
    )
      throw new Error('候选索引路径有误。')
  }

  const ledgerPath = join(work, 'published.json')
  const ledger = (await getObject('published.json', ledgerPath)) ? await json(ledgerPath) : {}
  if (ledger.latest?.candidate === candidate) {
    console.log(`候选 ${candidate} 已发布。`)
    process.exitCode = 0
  } else {
    if (head(`candidates/${candidate}/abandoned.json`)) throw new Error('该候选已作废。')
    if (ledger.pending && ledger.pending !== candidate)
      throw new Error(`请先重试未完成的候选 ${ledger.pending}。`)
    const written = Date.parse(head(`candidates/${candidate}/candidate.json`)?.LastModified)
    if (!ledger.pending && (!Number.isFinite(written) || Date.now() - written >= graceMs))
      throw new Error('候选已到期，请构建新的发布候选。')
    if ((ledger.latest?.version ?? null) !== record.expected)
      throw new Error('候选使用的上一版已变化，请重新构建候选。')
    const artifacts = []
    const files = join(work, 'assets')
    await mkdir(files)
    for (const item of record.assets) artifacts.push(await getVerified(item, files))
    const feeds = []
    for (const [index, metadata] of record.indices.entries()) {
      const directory = join(work, String(index))
      await mkdir(directory)
      const file = await getVerified(metadata, directory)
      feeds.push({ metadata, file })
    }

    ledger.channels ??= await readExistingChannels(work)
    const published = commitRelease(ledger, record, candidate, null)
    // 工作流文件有差异时 GitHub 可能拒绝建标签，先核实标签再锁定渠道账本。
    ensureReleaseTag({ repository, tag: `desktop-v${record.version}`, revision: record.revision })
    // 先记录发布前的渠道目标，部分发布失败后可沿用同一份基线。
    await writeFile(ledgerPath, JSON.stringify({ ...ledger, pending: candidate }))
    await putObject('published.json', ledgerPath, false)
    await publishGithub(
      record,
      artifacts,
      feeds.filter(({ metadata }) => metadata.mirror === 'github')
    )
    for (const { metadata, file } of feeds.filter(({ metadata }) => metadata.mirror === 'cdn'))
      await putObject(metadata.path, file, false)
    const publishedAt = Date.now()
    for (const [version, at] of Object.entries(published.retired))
      if (at === null) published.retired[version] = publishedAt
    await writeFile(ledgerPath, JSON.stringify(published))
    await putObject('published.json', ledgerPath, false)
    console.log(`已发布 ${record.version}。`)
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
