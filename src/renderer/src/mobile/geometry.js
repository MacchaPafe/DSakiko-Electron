/** @param {number} height 可见高度。 @param {number} footer 编辑区与底边留白。 @returns {number[]} 把手上沿到底边的三个距离。 */
export function sheetStops(height, footer) {
  const closed = Math.min(height, footer + 44)
  const half = Math.max(closed + 116, Math.round(height * (height < 570 ? 0.62 : 0.5)))
  return [closed, height - half < 132 ? height : half, height]
}

/** @param {number} start 起点。 @param {number} delta 上拉距离。 @param {number} speed 上拉速度。 @param {number[]} stops 停靠高度。 @returns {number} 目标档位。 */
export function snapSheet(start, delta, speed, stops) {
  if (Math.abs(delta) < 20) return start
  const direction = Math.sign(delta)
  if (Math.abs(speed) > 1.25 || Math.abs(delta) > (stops[2] - stops[0]) * 0.72)
    return direction > 0 ? 2 : 0
  return Math.max(0, Math.min(2, start + direction))
}

/** @param {object} options 模型的可见包围盒、用户镜头与舞台空间。 @returns {object} 仅用于本次绘制的镜头，保留原始设计坐标。 */
export function mobileFrame({
  width,
  height,
  bounds,
  layout,
  slot,
  secondary,
  version,
  zoom,
  story
}) {
  const base = version === 'v2' ? 1 : 1.875
  const dual = !!slot
  const ratio = bounds.width / bounds.height
  const fitWidth = (width * (dual ? 0.55 : 0.89)) / ratio
  const fitHeight = height * (version === 'v2' ? 1.05 : 1.8)
  // 半身模型的下缘需延伸到输入框后方，窄屏允许服装两侧出画。
  const pair = dual && height > width
  let minHeight = version === 'v2' ? height * 0.92 : 0
  if (pair) minHeight = height * 1.05
  const natural = Math.max(minHeight, Math.min(fitWidth, fitHeight))
  const scale = natural / (1024 * base)
  const h = scale * 1024 * layout.scale * zoom * (secondary ? 0.93 : 1)
  const margin = dual ? 0.14 : 0.09
  const top = height * (story ? 0.12 : margin)
  return {
    scale,
    modelScale: h / bounds.height,
    x: width * (0.5 + slot * (pair ? 0.235 : 0.218)) + layout.offsetX * scale,
    y: top + (layout.offsetY - 64) * scale
  }
}
