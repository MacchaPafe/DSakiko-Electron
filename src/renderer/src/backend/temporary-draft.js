import { reportFrontendError } from '../host/report-error.js'

/**
 * 仅用于一次操作内的短期资源，待发送附件和编辑器草稿由其所属会话管理。
 * @template T
 * @param {import('./client.js').BackendClient} client 当前连接。
 * @param {(draftId:string)=>Promise<T>} operation 使用临时资源的操作。
 * @returns {Promise<T>} 保留业务结果，清理故障交由维护日志处理。
 */
export async function withTemporaryDraft(client, operation) {
  const { draftId } = await client.assets.createDraft()
  try {
    return await operation(draftId)
  } finally {
    try {
      await client.assets.discardDraft(draftId)
    } catch (error) {
      // 停止续租后后端也会回收。不能让清理错误诱导用户重复导入。
      reportFrontendError('renderer.draftCleanup', error)
    }
  }
}
