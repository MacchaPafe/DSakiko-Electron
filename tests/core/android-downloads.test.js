import { generateKeyPairSync } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { signIndex } from '../../scripts/release/android.mjs'
import { androidDownloads } from '../../src/main/updates/android-downloads.js'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const releases = 'https://github.com/MacchaPafe/DSakiko-Electron/releases'
const beta = '0.2.0-beta.1'
const cdn = 'https://updates.dsakiko.com/android'
function index(channel, versionName, patch = {}) {
  return signIndex(
    {
      schema: 1,
      package: 'org.dsakiko.android',
      channel,
      versionName,
      versionCode: 8,
      size: 123,
      sha256: 'a'.repeat(64),
      commit: 'b'.repeat(40),
      smokeOnly: false,
      ...patch
    },
    privateKey
  )
}
const missing = () => new Response(null, { status: 404 })

test('首发前仅在两个渠道的全部来源都返回 404 时提示尚未发布', async () => {
  const fetch = vi.fn(missing)
  expect(await androidDownloads(fetch, publicKey)).toEqual({
    packages: [],
    releases,
    problem: false
  })
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    expect.arrayContaining([
      cdn + '/stable/index.json',
      cdn + '/beta/index.json',
      'https://raw.githubusercontent.com/MacchaPafe/DSakiko-Electron/refs/heads/update-index/android/beta/index.json'
    ])
  )
  const failed = await androidDownloads(
    async (url) => (url.startsWith(cdn) ? new Response(null, { status: 403 }) : missing()),
    publicKey
  )
  expect(failed).toMatchObject({ packages: [], problem: true })
})

test('仅有测试版时按固定来源生成 APK 和标签链接，不使用索引里的任意地址', async () => {
  const info = index('beta', beta, { url: 'https://example.org/other.apk' })
  const result = await androidDownloads(
    async (url) => (url.endsWith('/beta/index.json') ? Response.json(info) : missing()),
    publicKey
  )
  expect(result).toEqual({
    releases,
    problem: false,
    packages: [
      {
        beta: true,
        version: beta,
        url: cdn + '/beta/0.2.0-beta.1/DSakiko-0.2.0-beta.1.apk',
        page: releases + '/tag/android-v0.2.0-beta.1'
      }
    ]
  })
})

test('CDN 校验失败改用已验签的 GitHub 附件，稳定版优先', async () => {
  const result = await androidDownloads(async (url) => {
    if (url.startsWith(cdn)) return Response.json({ ...index('beta', beta), signature: 'bad' })
    if (url.endsWith('/stable/index.json')) return Response.json(index('stable', '0.1.0'))
    return Response.json(index('beta', beta))
  }, publicKey)
  expect(result.problem).toBe(false)
  expect(result.packages.map((p) => p.version)).toEqual(['0.1.0', beta])
  expect(result.packages[1].url).toBe(
    releases + '/download/android-v0.2.0-beta.1/DSakiko-0.2.0-beta.1.apk'
  )
})

test.each(['0.2.0', beta])('Beta 渠道同步稳定版或仍是旧版 %s 时仅显示稳定版', async (version) => {
  const result = await androidDownloads(
    async (url) =>
      url.endsWith('/stable/index.json')
        ? Response.json(index('stable', '0.2.0'))
        : Response.json(index('beta', version)),
    publicKey
  )
  expect(result.packages).toMatchObject([{ version: '0.2.0', beta: false }])
})

test('拒绝串用渠道、冒烟包、签名损坏、错误包名和过大的响应，另一个来源的 404 不掩盖错误', async () => {
  for (const body of [
    index('candidate', beta),
    index('beta', beta, { smokeOnly: true }),
    { ...index('beta', beta), payload: 'e30=' },
    index('beta', beta, { package: 'other' }),
    index('beta', beta, { notes: 'x'.repeat(128 * 1024) })
  ]) {
    const result = await androidDownloads(
      async (url) => (url.startsWith(cdn) ? Response.json(body) : missing()),
      publicKey
    )
    expect(result).toMatchObject({ packages: [], problem: true })
  }
})

test('一个渠道暂时不可用时保留另一渠道可用的下载链接并提示', async () => {
  const result = await androidDownloads(async (url) => {
    if (url.endsWith('/stable/index.json')) throw Error('offline')
    return Response.json(index('beta', beta))
  }, publicKey)
  expect(result).toMatchObject({ problem: true, packages: [{ version: beta, beta: true }] })
})
