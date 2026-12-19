/** @returns {import('../runtime.js').RunningExperiment} 保留本次启动采样，布局切换不会重复计时。 */
export function start() {
  const elapsed = (performance.now() / 1000).toFixed(2)
  function StartupTime() {
    return <span>启动 {elapsed} 秒</span>
  }
  return { Overlay: StartupTime, dispose() {} }
}
