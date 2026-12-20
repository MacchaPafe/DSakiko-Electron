import { useEffect, useRef, useState } from 'react'
import {
  Crosshair,
  Flashlight,
  FlashlightOff,
  Pin,
  Sun,
  Moon,
  Square,
  SquareCheck
} from 'lucide-react'
import { readParts, illuminate } from './lighting.js'
import './flashlight.css'

const labels = { left: '左眼', right: '右眼', nose: '鼻尖', mouth: '嘴部', chin: '下巴' }
const tones = { warm: [1, 0.58, 0.16], cool: [0.23, 0.65, 1] }

function watchActor(surface, layer, beam, update) {
  const model = surface.model
  const controller = new AbortController()
  const markers = document.createElement('div')
  markers.className = 'torch-markers'
  layer.append(markers)
  let detach
  const nodes = {}
  function mark(points) {
    if (!layer.hasAttribute('data-points')) return
    const rect = layer.getBoundingClientRect()
    for (const [name, point] of Object.entries(points)) {
      if (!nodes[name]) {
        const dot = document.createElement('i')
        dot.dataset.point = name
        dot.title = labels[name]
        markers.append(dot)
        nodes[name] = dot
      }
      nodes[name].style.transform =
        'translate(' + (point.x - rect.left) + 'px,' + (point.y - rect.top) + 'px)'
    }
  }
  const actor = {
    model,
    tracked: false,
    loading: true,
    close() {
      controller.abort()
      detach?.()
      markers.remove()
    }
  }
  void readParts(model, controller.signal)
    .then((parts) => {
      if (!parts || controller.signal.aborted || model.destroyed) return
      detach = illuminate(surface, parts, beam, mark)
      actor.tracked = true
    })
    .catch(() => {
      // 缺少部件名或旧版模型仍可使用背景遮罩，不自动改变用户的开关。
    })
    .finally(() => {
      actor.loading = false
      if (!controller.signal.aborted) update()
    })
  return actor
}

function attach(stage, toolbar, options, setStatus, setValue, position) {
  const scene = toolbar.closest('.home-stage')
  const canvas = scene.querySelector('.home-canvas')
  const layer = document.createElement('div')
  layer.className = 'torch-layer'
  layer.setAttribute('aria-hidden', 'true')
  // 遮罩在透明舞台背后，定位点在舞台前方。两者都不参与角色网格的乘色。
  const overlay = document.createElement('div')
  overlay.className = 'torch-points'
  overlay.setAttribute('aria-hidden', 'true')
  canvas.before(layer)
  canvas.after(overlay)
  const actors = new Map()
  const beam = { current: null }
  let frame, signature
  function update() {
    const list = Array.from(actors.values())
    const count = list.filter((a) => a.tracked).length
    if (!list.length) return setStatus('等待角色')
    if (list.some((a) => a.loading)) return setStatus('定位中')
    if (!count) return setStatus('未识别面部')
    setStatus(count === list.length ? '面部跟踪' : '部分跟踪')
  }
  function move(event) {
    if (options.current.pinned || event.pointerType === 'touch' || !canvas.contains(event.target))
      return
    const rect = scene.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    position.current = {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height
    }
  }
  function tick() {
    const { size, tone, points, background, actorLight } = options.current
    const { x, y } = position.current
    const rect = scene.getBoundingClientRect()
    const radius = Math.max(60, (Math.min(rect.width, rect.height) * size) / 100)
    beam.current = actorLight
      ? {
          x: rect.left + x * rect.width,
          y: rect.top + y * rect.height,
          radius,
          rgb: tones[tone]
        }
      : null
    const next = [x, y, radius, tone, points, background].join('/')
    if (next !== signature) {
      signature = next
      layer.style.setProperty('--beam-x', x * 100 + '%')
      layer.style.setProperty('--beam-y', y * 100 + '%')
      layer.style.setProperty('--beam-radius', radius + 'px')
      layer.dataset.tone = tone
      layer.hidden = !background
      overlay.toggleAttribute('data-points', points)
    }
    const surfaces = (stage.current?.actors ?? [])
      .map((actor) => actor.surface)
      .filter((s) => s?.model && !s.model.destroyed)
    let changed = false
    for (const [model, actor] of actors) {
      if (!surfaces.some((s) => s.model === model)) {
        actor.close()
        actors.delete(model)
        changed = true
      }
    }
    for (const surface of surfaces) {
      if (!actors.has(surface.model)) {
        actors.set(surface.model, watchActor(surface, overlay, beam, update))
        changed = true
      }
    }
    if (changed) update()
    frame = requestAnimationFrame(tick)
  }
  let pinPointer
  function pin(event) {
    pinPointer = null
    if (!event.shiftKey || event.button !== 0 || event.pointerType === 'touch') return
    pinPointer = event.pointerId
    move(event)
    event.stopPropagation()
    setValue((old) => ({ ...old, pinned: !old.pinned }))
  }
  // 剧情模式在根节点捕获按下，再通过 click 翻句。固定光源不应推进台词。
  function skipPinClick(event) {
    if (pinPointer != null && pinPointer === event.pointerId) event.stopPropagation()
    pinPointer = null
  }
  canvas.addEventListener('pointerdown', pin, true)
  canvas.addEventListener('click', skipPinClick, true)
  canvas.addEventListener('pointermove', move)
  tick()
  return () => {
    cancelAnimationFrame(frame)
    canvas.removeEventListener('pointerdown', pin, true)
    canvas.removeEventListener('click', skipPinClick, true)
    canvas.removeEventListener('pointermove', move)
    for (const actor of actors.values()) actor.close()
    layer.remove()
    overlay.remove()
  }
}

function LightToggle({ label, checked, onChange }) {
  const Indicator = checked ? SquareCheck : Square
  return (
    <button type="button" aria-pressed={checked} onClick={() => onChange(!checked)}>
      <Indicator size={15} aria-hidden="true" />
      {label}
    </button>
  )
}

/** @param {import('../runtime.js').OverlayProps} props 主页舞台。@returns {import('react').ReactElement} 设备实验工具条。 */
export default function Torch({ stage }) {
  const toolbar = useRef(null)
  const position = useRef({ x: 0.5, y: 0.36 })
  const [running, setRunning] = useState(true)
  const [status, setStatus] = useState('等待角色')
  const [value, setValue] = useState({
    size: 35,
    tone: 'cool',
    points: false,
    pinned: false,
    background: false,
    actorLight: true
  })
  const options = useRef(value)
  useEffect(() => {
    options.current = value
  }, [value])
  useEffect(() => {
    if (running) return attach(stage, toolbar.current, options, setStatus, setValue, position)
  }, [stage, running])
  const warm = value.tone === 'warm'
  const Icon = running ? Flashlight : FlashlightOff
  const Tone = warm ? Sun : Moon
  return (
    <div
      className="torch-tools"
      ref={toolbar}
      role="group"
      aria-label="手电筒工具"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        title={running ? '暂时关灯' : '打开手电筒'}
        aria-label="手电筒电源"
        aria-pressed={running}
        onClick={() => setRunning(!running)}
      >
        <Icon size={16} />
        手电筒
      </button>
      {running && (
        <>
          <LightToggle
            label="压暗背景"
            checked={value.background}
            onChange={(background) => setValue({ ...value, background })}
          />
          <LightToggle
            label="角色受光"
            checked={value.actorLight}
            onChange={(actorLight) => setValue({ ...value, actorLight })}
          />
          <button
            type="button"
            title="按住 Shift 点击舞台固定或释放光源"
            aria-label="固定光源位置"
            aria-pressed={value.pinned}
            onClick={() => setValue({ ...value, pinned: !value.pinned })}
          >
            <Pin size={15} />
          </button>
          <button
            type="button"
            title={warm ? '切换到冷光' : '切换到暖光'}
            aria-label={warm ? '切换到冷光' : '切换到暖光'}
            onClick={() => setValue({ ...value, tone: warm ? 'cool' : 'warm' })}
          >
            <Tone size={16} />
            {warm ? '暖光' : '冷光'}
          </button>
          <input
            type="range"
            aria-label="光束半径"
            title="光束半径"
            min="12"
            max="75"
            value={value.size}
            onChange={(event) => setValue({ ...value, size: event.target.valueAsNumber })}
          />
          <button
            type="button"
            title="显示双眼、鼻子、嘴和下巴定位点"
            aria-label="显示定位点"
            aria-pressed={value.points}
            onClick={() => setValue({ ...value, points: !value.points })}
          >
            <Crosshair size={15} />
            {status}
          </button>
        </>
      )}
    </div>
  )
}
