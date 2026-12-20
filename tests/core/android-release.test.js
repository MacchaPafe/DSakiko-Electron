import { expect, test, vi, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import {
  candidateLife,
  candidatePrefix,
  channelsFor,
  expiredObjects,
  publishAction,
  reserveCode
} from '../../scripts/release/android-state.mjs'
import { checkAdvance, checkRun } from '../../scripts/release/android-publish.mjs'
import { signIndex, verifyIndex } from '../../scripts/release/android.mjs'
import { getObject, listObjects, putObject } from '../../scripts/release/storage.mjs'

vi.mock('../../scripts/release/storage.mjs', async (load) => ({
  ...(await load()),
  getObject: vi.fn(),
  putObject: vi.fn(),
  listObjects: vi.fn()
}))
afterEach(() => vi.unstubAllEnvs())
const info = {
  candidateId: '12345-2',
  commit: 'a'.repeat(40),
  sha256: 'b'.repeat(64),
  versionName: '0.2.0-beta.1',
  versionCode: 7,
  smokeOnly: false
}
const record = {
  id: info.candidateId,
  versionCode: 7,
  versionName: info.versionName,
  sha256: info.sha256
}
const empty = { latest: null, pending: null }

test('候选严格绑定一次构建，测试版不能写稳定渠道', () => {
  expect(candidatePrefix('12345-2')).toBe('android/candidates/12345-2/')
  for (const id of ['', '123', '1-0', '1-2/../x', '1-1\n', 'https://host/1-2'])
    expect(() => candidatePrefix(id)).toThrow()
  expect(channelsFor(info.versionName)).toEqual(['beta'])
  expect(channelsFor('0.2.0')).toEqual(['stable', 'beta'])
  expect(() => channelsFor('0.2.0.beta')).toThrow()
  const run = {
    id: 12345,
    run_attempt: 2,
    head_branch: 'master',
    event: 'workflow_dispatch',
    path: '.github/workflows/android-build-candidate.yml',
    head_sha: info.commit,
    conclusion: 'success'
  }
  checkRun(run, info, 'master')
  checkRun({ ...run, path: run.path + '@master' }, info, 'master')
  checkRun({ ...run, path: run.path + '@refs/heads/master' }, info, 'master')
  expect(() => checkRun({ ...run, path: run.path + '@dev' }, info, 'master')).toThrow()
  for (const change of [
    { id: 1 },
    { run_attempt: 3 },
    { path: 'other.yml' },
    { head_branch: 'dev' },
    { event: 'push' },
    { head_sha: 'wrong' },
    { conclusion: 'failure' }
  ])
    expect(() => checkRun({ ...run, ...change }, info, 'master')).toThrow()
})

test('私钥签名覆盖冒烟标志、有效期、二维码身份和发布说明', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const data = {
    ...info,
    schema: 1,
    channel: 'candidate',
    package: 'org.dsakiko.android',
    size: 123,
    createdAt: Date.now(),
    notes: '试用'
  }
  const signed = signIndex(data, keys.privateKey)
  expect(verifyIndex(signed, 'candidate', keys.publicKey)).toEqual(data)
  expect(() => verifyIndex(signed, 'beta', keys.publicKey)).toThrow()
  for (const change of [
    { candidateId: '12345-1' },
    { notes: '' },
    { smokeOnly: true },
    { createdAt: 1 }
  ]) {
    const payload = Buffer.from(JSON.stringify({ ...data, ...change })).toString('base64')
    expect(() => verifyIndex({ ...signed, payload }, 'candidate', keys.publicKey)).toThrow()
  }
})

test('版本码跳过已放弃的候选，按不可变路径预留', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'android-code-'))
  try {
    const env = join(dir, 'env')
    vi.stubEnv('GITHUB_ENV', env)
    getObject.mockResolvedValue(false)
    listObjects.mockReturnValue([
      { Key: 'android/version-codes/53.json' },
      { Key: 'android/version-codes/9.json' }
    ])
    await reserveCode(dir, '12345-2', '0.2.0-beta.1')
    expect(putObject).toHaveBeenCalledWith('android/version-codes/54.json', expect.any(String))
    expect(await readFile(env, 'utf8')).toBe('ANDROID_VERSION_CODE=54\n')
    listObjects.mockReturnValue([{ Key: 'android/version-codes/2100000000.json' }])
    await expect(reserveCode(dir, '12345-3', '0.2.0')).rejects.toThrow('越界')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('中断时只允许同一份候选恢复，拒绝覆盖、降级与冒烟发布', () => {
  expect(publishAction(empty, info)).toBe('start')
  expect(publishAction({ ...empty, pending: record }, info)).toBe('resume')
  expect(publishAction({ ...empty, latest: record }, info)).toBe('done')
  expect(() => publishAction(empty, { ...info, smokeOnly: true })).toThrow('冒烟')
  expect(() =>
    publishAction({ ...empty, pending: record }, { ...info, candidateId: '12345-3' })
  ).toThrow('重试')
  expect(() => publishAction({ ...empty, pending: record }, { ...info, sha256: 'bad' })).toThrow(
    '不一致'
  )
  expect(() =>
    publishAction({ ...empty, latest: record }, { ...info, candidateId: '12345-3', versionCode: 8 })
  ).toThrow()
  checkAdvance(info, { ...info })
  checkAdvance(info, { ...info, versionName: '0.2.0', versionCode: 8 })
  for (const change of [
    { versionName: '0.1.0', versionCode: 8 },
    { versionCode: 9 },
    { versionName: '0.2.0' },
    { sha256: 'wrong' }
  ])
    expect(() => checkAdvance(info, { ...info, ...change })).toThrow()
})

test('回收按整组最后写入时间计算，保护未完成发布及非候选路径', () => {
  const now = Date.now()
  const old = (id, file = 'index.json') => ({
    Key: candidatePrefix(id) + file,
    LastModified: new Date(now - candidateLife - 1000).toISOString()
  })
  const objects = [
    old('1-1'),
    old('2-1'),
    old('3-1'),
    { ...old('2-1', 'qr.png'), LastModified: new Date(now).toISOString() }
  ]
  expect(expiredObjects(objects, '3-1', now)).toEqual([old('1-1').Key])
  for (const Key of [
    'android/published.json',
    'android/stable/index.json',
    'android/version-codes/4.json',
    'candidates/1-1/index.json'
  ])
    expect(() => expiredObjects([{ ...old('1-1'), Key }], null, now)).toThrow()
})
