import { Buffer } from 'node:buffer'
import { requireValue } from './support.js'

/**
 * 按实际读到的字节数限制内存，不依赖可能缺失或代表压缩前后不同大小的响应头。
 * @param {Response} response 已由业务检查状态的请求结果。
 * @param {{limit:number,code:string,message?:string,signal?:AbortSignal,onProgress?:(loaded:number)=>void}} options 限额、业务错误与进度。
 * @returns {Promise<Buffer>} 原始字节，长度核对、校验摘要和解析由调用方完成。
 */
export async function readLimitedBytes(response, { limit, code, message, signal, onProgress }) {
  requireValue(response.body, code, message)
  const reader = response.body.getReader()
  const chunks = []
  let loaded = 0
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) return Buffer.concat(chunks, loaded)
      loaded += value.byteLength
      requireValue(loaded <= limit, code, message)
      chunks.push(value)
      onProgress?.(loaded)
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
