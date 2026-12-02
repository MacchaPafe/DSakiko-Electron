import { execFileSync } from 'node:child_process'
import { beforeEach, expect, test, vi } from 'vitest'
import { ensureReleaseTag } from '../../scripts/release/tag.mjs'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
const revision = 'a'.repeat(40)
const tag = 'desktop-v0.1.0-beta.5'
const ref = 'refs/tags/' + tag
const candidate = { repository: 'example/desktop', tag, revision }
const matched = `${revision}\t${ref}`
beforeEach(() => execFileSync.mockReset())

test.each([matched, `${'b'.repeat(40)}\t${ref}\n${revision}\t${ref}^{}`])(
  '重试时可以复用对应候选的远端标签',
  (output) => {
    execFileSync.mockReturnValueOnce(output)
    ensureReleaseTag(candidate)
    expect(execFileSync).toHaveBeenCalledTimes(1)
  }
)

test('按候选源 SHA 创建标签并再次核实', () => {
  execFileSync.mockReturnValueOnce('').mockReturnValueOnce('').mockReturnValueOnce(matched)
  ensureReleaseTag(candidate)
  expect(execFileSync).toHaveBeenNthCalledWith(
    2,
    'gh',
    [
      'api',
      '--method',
      'POST',
      'repos/example/desktop/git/refs',
      '-f',
      'ref=' + ref,
      '-f',
      'sha=' + revision
    ],
    expect.any(Object)
  )
  expect(execFileSync).toHaveBeenCalledTimes(3)
})

test('同名标签指向其他提交时停止', () => {
  execFileSync.mockReturnValueOnce(`${'b'.repeat(40)}\t${ref}`)
  expect(() => ensureReleaseTag(candidate)).toThrow('候选源提交')
  expect(execFileSync).toHaveBeenCalledTimes(1)
})

test('GitHub 403 时提示维护者在准确的候选提交补建标签', () => {
  execFileSync
    .mockReturnValueOnce('')
    .mockImplementationOnce(() => {
      throw Object.assign(new Error('GitHub'), {
        stderr: 'gh: Resource not accessible by integration (HTTP 403)'
      })
    })
    .mockReturnValueOnce('')
  expect(() => ensureReleaseTag(candidate)).toThrow(`git push origin ${revision}:${ref}`)
})
