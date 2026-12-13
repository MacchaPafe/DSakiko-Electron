import { test, vi, expect } from 'vitest'
import { withTemporaryDraft } from '../../src/renderer/src/backend/temporary-draft.js'

test('清理故障不会覆盖成功、取消或原本的导入错误', async () => {
  const createDraft = vi.fn(async () => ({ draftId: 'temp' }))
  const discardDraft = vi.fn(async () => {
    throw new Error('清理失败')
  })
  const client = { assets: { createDraft, discardDraft } }
  const imported = { chatIds: ['ok'] }
  const failed = new Error('原始失败')
  const reportFrontendError = vi.fn(async () => {})
  vi.stubGlobal('window', { dsakikoHost: { reportFrontendError } })
  try {
    await expect(
      withTemporaryDraft(client, async (id) => {
        expect(id).toBe('temp')
        return imported
      })
    ).resolves.toBe(imported)
    await expect(withTemporaryDraft(client, async () => {})).resolves.toBeUndefined()
    await expect(
      withTemporaryDraft(client, async () => {
        throw failed
      })
    ).rejects.toBe(failed)
    expect(discardDraft.mock.calls).toEqual([['temp'], ['temp'], ['temp']])
    expect(reportFrontendError).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
})
