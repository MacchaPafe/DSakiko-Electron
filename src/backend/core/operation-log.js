import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const context = new AsyncLocalStorage()
let sink

/** 由桌面宿主安装本机日志接收器，独立业务实例可直接运行。 */
export function setOperationLog(target) {
  sink = target
}

/** 仅由调用方提供固定事件名称与技术字段，业务参数不进入日志。 */
export function logEvent(source, event, fields = {}, level = 'INFO') {
  sink?.write({ ...context.getStore(), source, event, level, ...fields })
}

/** 在转成公开错误之前记录异常。相同异常在不同边界传播时共用编号。 */
export function logFault(error, options = {}) {
  if (!sink || error?.name === 'AbortError' || error?.problem?.code === 'cancelled') return
  return sink.fault(error, {
    source: 'backend',
    operation: 'backend.operation',
    ...context.getStore(),
    ...options
  })
}

/** 为异步操作及其派生任务关联同一编号；只记录白名单路由或固定阶段名称。 */
export async function loggedOperation(
  source,
  operation,
  run,
  { trace = true, notify = true } = {}
) {
  if (!sink) return run()
  const operationId = context.getStore()?.operationId ?? randomUUID()
  return context.run({ source, operation, operationId }, async () => {
    const start = Date.now()
    if (trace) logEvent(source, 'started')
    try {
      const value = await run()
      if (trace) {
        const failed = value?.status === 'failed' || (source === 'main' && value?.problem)
        const event = failed ? 'failed' : value?.status === 'cancelled' ? 'cancelled' : 'completed'
        logEvent(
          source,
          event,
          { durationMs: Date.now() - start, errorId: value?.problem?.errorId },
          failed ? 'WARN' : 'INFO'
        )
      }
      return value
    } catch (error) {
      if (error?.name === 'AbortError' || error?.problem?.code === 'cancelled') {
        if (trace) logEvent(source, 'cancelled', { durationMs: Date.now() - start })
      } else {
        logFault(error, { notify, durationMs: Date.now() - start })
      }
      throw error
    }
  })
}
