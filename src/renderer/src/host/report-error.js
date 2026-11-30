/** 只向宿主提交错误类型和调用位置，错误信息可能包含用户正文。 */
export function reportFrontendError(operation, error) {
  if (error?.name === 'AbortError') return
  const stack = typeof error?.stack === 'string' ? error.stack : ''
  const frames = stack.split('\n').filter((line) => /^\s*at /.test(line))
  void globalThis.window?.dsakikoHost
    ?.reportFrontendError?.({
      operation,
      name: error?.name || 'Error',
      stack: '\n' + frames.join('\n').slice(0, 15000)
    })
    .catch(() => {})
}
