function snapshotError(error, depth = 0) {
  const stack = typeof error?.stack === 'string' ? error.stack.slice(0, 16000) : ''
  const frames = stack.split('\n').filter((line) => /^\s*at /.test(line))
  return {
    name: error?.name || 'Error',
    stack: '\n' + frames.join('\n'),
    ...(depth < 5 &&
      error?.cause instanceof Error && { cause: snapshotError(error.cause, depth + 1) })
  }
}

/** @param {string} operation 故障操作名。 @param {Error} error 捕获的原始异常。 @returns {void} */
export function reportFrontendError(operation, error) {
  if (error?.name === 'AbortError') return
  void globalThis.window?.dsakikoHost
    ?.reportFrontendError?.({ operation, ...snapshotError(error) })
    .catch(() => {})
}
