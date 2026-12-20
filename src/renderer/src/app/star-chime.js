/** @param {number} rate 当前输出设备采样率。 @returns {Float32Array} 星铃的单声道采样。 */
export function makeRing(rate) {
  const pcm = new Float32Array(Math.ceil(rate * 0.46))
  // 每个分音分别插值时间（毫秒）、振幅和频率，避免切换音高时相位跳变。
  function partial(volume, phase, points) {
    if (points.some((p) => p[2] >= rate * 0.47)) return
    for (let j = 1; j < points.length; j++) {
      const [a, lo, f0] = points[j - 1],
        [b, hi, f1] = points[j]
      const end = Math.ceil((b * rate) / 1000)
      for (let i = Math.ceil((a * rate) / 1000); i < end; i++) {
        const u = ((i * 1000) / rate - a) / (b - a)
        const level = lo + (hi - lo) * u
        pcm[i] += volume * level * Math.sin(phase)
        phase += ((2 * Math.PI) / rate) * (f0 + (f1 - f0) * u)
      }
    }
  }
  // 主音先下滑再回到 A6，短促收轻后留一层回声。
  partial(0.8, 0, [
    [2, 0, 1930],
    [4, 0.07, 1870],
    [6, 0.25, 1775],
    [9, 0.34, 1750],
    [12, 0.31, 1692],
    [14, 0.38, 1716],
    [18, 0.77, 1750],
    [22, 0.94, 1751],
    [28, 1, 1756],
    [33, 0.98, 1759],
    [39, 0.89, 1762],
    [45, 0.65, 1761],
    [52, 0.33, 1760],
    [58, 0.22, 1751],
    [66, 0.2, 1755],
    [76, 0.21, 1758],
    [88, 0.16, 1754],
    [100, 0.09, 1750],
    [114, 0.013, 1772],
    [130, 0.055, 1769],
    [146, 0.058, 1753],
    [168, 0, 1741]
  ])
  // 高频泛音比主音先到峰值。
  partial(0.176, 1.2, [
    [3, 0, 5460],
    [6, 0.22, 5300],
    [11, 0.5, 5253],
    [15, 0.85, 5255],
    [18, 1, 5268],
    [21, 0.79, 5274],
    [25, 0.22, 5268],
    [28, 0, 5290],
    [34, 0.21, 5290],
    [38, 0.28, 5280],
    [44, 0.22, 5276],
    [52, 0.04, 5286],
    [73, 0, 5270]
  ])
  partial(0.023, 0.6, [
    [3, 0, 8810],
    [7, 0.87, 8780],
    [12, 1, 8793],
    [19, 0.52, 8780],
    [27, 0, 8800]
  ])
  partial(0.012, 0, [
    [4, 0, 12340],
    [8, 1, 12310],
    [12, 0.79, 12295],
    [18, 0, 12310]
  ])
  partial(0.023, 2, [
    [13, 0, 3480],
    [22, 1, 3500],
    [35, 0.92, 3520],
    [50, 0, 3524]
  ])
  // 两道轻微错开的尾音以不同速度消退。
  partial(0.023, 0, [
    [150, 0, 1779],
    [177, 0.94, 1767],
    [194, 0.66, 1736],
    [222, 1, 1759],
    [243, 0.56, 1746],
    [273, 0.92, 1733],
    [315, 0, 1764]
  ])
  partial(0.013, 1, [
    [168, 0, 1744],
    [211, 0.85, 1758],
    [258, 1, 1742],
    [291, 0.36, 1754],
    [343, 0.74, 1761],
    [370, 0.98, 1750],
    [449, 0, 1756]
  ])
  return pcm
}

let audio, buffer, output, idleTimer
let lastTone = -Infinity

function prepare() {
  const Context = window.AudioContext || window.webkitAudioContext
  audio = new Context()
  const pcm = makeRing(audio.sampleRate)
  buffer = audio.createBuffer(1, pcm.length, audio.sampleRate)
  buffer.getChannelData(0).set(pcm)
  output = audio.createGain()
  // 与试听版的 30% 音量和连点限幅保持一致，独立于角色语音和背景音乐的增益。
  output.gain.value = 0.42 * 0.3
  const limiter = audio.createDynamicsCompressor()
  limiter.threshold.value = -12
  limiter.knee.value = 8
  limiter.ratio.value = 6
  limiter.attack.value = 0.002
  limiter.release.value = 0.09
  output.connect(limiter)
  limiter.connect(audio.destination)
  lastTone = -Infinity
}

/** @returns {Promise<void>} 只在用户操作时建立音频上下文，重复点击共用同一份采样。 */
export async function playRing() {
  if (document.hidden) return
  try {
    if (!audio || audio.state === 'closed') prepare()
    if (audio.state !== 'running') await audio.resume()
    const at = audio.currentTime + 0.004
    if (at - lastTone < 0.047) return
    // 保留合成结果供下一次点击复用，空闲时暂停音频上下文。
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => void audio.suspend().catch(() => {}), 3000)
    if (document.hidden) return
    lastTone = at
    const source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(output)
    source.onended = () => source.disconnect()
    source.start(at)
  } catch {
    // 系统占用声道或浏览器限制声音时，仍允许原操作完成。
  }
}
