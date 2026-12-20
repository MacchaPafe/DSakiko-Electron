const options = { radius: 32, stars: 15, life: 720, glow: '#aebaff' }
// 只重绘指尖附近的小块区域，高分屏上也无需逐帧清空一整张舞台。
const size = 160
const center = size / 2
const clamp = (value) => Math.min(1, Math.max(0, value))
const active = new Set()
let frame = 0

function star(ctx, x, y, s, angle, a, large = false) {
  if (s < 0.15 || a <= 0) return
  ctx.save()
  ctx.globalAlpha = clamp(a)
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.fillStyle = large ? '#fffefd' : '#f0f6ff'
  ctx.shadowColor = options.glow
  ctx.shadowBlur = large ? 13 : 5
  ctx.beginPath()
  ctx.moveTo(0, -s)
  const t = s * 0.29
  ctx.quadraticCurveTo(t, -t, s, 0)
  ctx.quadraticCurveTo(t, t, 0, s)
  ctx.quadraticCurveTo(-t, t, -s, 0)
  ctx.quadraticCurveTo(-t, -t, 0, -s)
  ctx.closePath()
  ctx.fill()
  if (large) {
    ctx.shadowBlur = 3
    ctx.shadowColor = '#fff'
    ctx.fill()
  }
  ctx.restore()
}
const mixAngle = (effect, t) => effect.start + 6.59 * (1 - Math.pow(1 - clamp(t / 0.46), 2.05))
function draw(effect, t) {
  const { ctx, sparks } = effect
  const x = center,
    y = center,
    r = options.radius
  ctx.clearRect(0, 0, size, size)
  const end = mixAngle(effect, t),
    fade = clamp((0.49 - t) / 0.19)
  if (fade > 0) {
    const arc = Math.min(2.08, end - effect.start) * clamp((0.47 - t) / 0.21)
    const a = end - arc
    const grad = ctx.createLinearGradient(
      x + Math.cos(a) * r,
      y + Math.sin(a) * r,
      x + Math.cos(end) * r,
      y + Math.sin(end) * r
    )
    grad.addColorStop(0, 'rgba(176,196,255,0)')
    grad.addColorStop(0.55, 'rgba(219,230,255,.78)')
    grad.addColorStop(1, 'white')
    ctx.save()
    ctx.globalAlpha = fade
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.arc(x, y, r, a, end)
    ctx.shadowColor = options.glow
    ctx.shadowBlur = 9
    ctx.strokeStyle = grad
    ctx.lineWidth = 1.55
    ctx.stroke()
    ctx.globalAlpha = fade * 0.28
    ctx.lineWidth = 3.5
    ctx.stroke()
    ctx.restore()
    star(
      ctx,
      x + Math.cos(end) * r,
      y + Math.sin(end) * r,
      r * 0.324 * clamp(t / 0.044) * (1 - 0.52 * clamp(t / 0.4)),
      end * 0.63,
      fade,
      true
    )
  }
  for (const spark of sparks) {
    const age = (t - spark.at) / spark.life
    if (age < 0 || age > 1) continue
    const u = spark.angle + age * spark.drift,
      rad = r * (spark.offset + spark.move * age)
    const pulse = Math.sin(Math.PI * Math.pow(age, 0.67))
    star(
      ctx,
      x + Math.cos(u) * rad,
      y + Math.sin(u) * rad - spark.rise * age,
      spark.size * pulse * (0.85 + 0.22 * Math.cos(age * 12 + u)),
      spark.rot + age * 1.4,
      clamp(4 * pulse) * (0.9 - 0.34 * age)
    )
  }
}

function remove(effect) {
  effect.canvas.remove()
  active.delete(effect)
}

function tick(now) {
  for (const effect of active) {
    const elapsed = now - effect.time
    if (elapsed >= options.life || !effect.canvas.isConnected) remove(effect)
    else {
      // 底部弹层过渡时 transform 会改变 fixed 的坐标原点。按实际屏幕位置抵消平移。
      if (effect.sheet) {
        const rect = effect.canvas.getBoundingClientRect()
        effect.dx += effect.x - rect.left
        effect.dy += effect.y - rect.top
        effect.canvas.style.transform = 'translate(' + effect.dx + 'px,' + effect.dy + 'px)'
      }
      draw(effect, Math.max(0, elapsed) / options.life)
    }
  }
  frame = active.size ? requestAnimationFrame(tick) : 0
}

/** @param {PointerEvent} event 已排除拖动、长按和多指缩放的轻触。 @returns {void} */
export function sparkle(event) {
  const canvas = document.createElement('canvas')
  const dpr = Math.min(window.devicePixelRatio || 1, 3)
  canvas.width = canvas.height = Math.round(size * dpr)
  canvas.className = 'tap-stars'
  canvas.setAttribute('aria-hidden', 'true')
  Object.assign(canvas.style, {
    position: 'fixed',
    left: event.clientX - center + 'px',
    top: event.clientY - center + 'px',
    width: size + 'px',
    height: size + 'px',
    pointerEvents: 'none',
    zIndex: '2147483647'
  })
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(dpr, dpr)
  // 原生对话框和弹层在文档顶层。跟随触点所在层，不另开弹层占用返回键。
  const layer = event.target.closest('dialog[open],[popover]') ?? document.body
  layer.append(canvas)
  const rand = Math.random,
    start = -1.92 + rand() * 0.45
  const effect = {
    canvas,
    ctx,
    start,
    time: performance.now(),
    sparks: [],
    sheet: layer.matches('.computer-sheet'),
    x: event.clientX - center,
    y: event.clientY - center,
    dx: 0,
    dy: 0
  }
  for (let i = 0; i < options.stars; i++) {
    const at = 0.022 + (0.32 * (i + rand())) / options.stars
    effect.sparks.push({
      at,
      angle: mixAngle(effect, at) - 0.19 + rand() * 0.36,
      life: 0.23 + rand() * 0.46,
      offset: 0.83 + rand() * 0.33,
      move: rand() * 0.62 - 0.19,
      drift: (rand() - 0.5) * 0.5,
      rise: rand() * 11,
      size: i % 4 === 0 ? 3.8 : 1.2 + rand() * 1.8,
      rot: Math.random()
    })
  }

  if (active.size >= 8) remove(active.values().next().value)
  active.add(effect)
  if (!frame) frame = requestAnimationFrame(tick)
}
