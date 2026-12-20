import { Flashlight } from 'lucide-react'

/** @type {import('./runtime.js').Experiment[]} */
export const experiments = [
  {
    id: 'flashlight',
    title: '角色手电筒',
    Icon: Flashlight,
    scope: 'device',
    activation: 'immediate',
    defaultEnabled: false,
    available: (host) => Boolean(host.windowControls),
    description: '光照效果测试。移动鼠标给角色打光，Shift 加单击固定或释放光源。',
    load: async () => {
      const { default: Overlay } = await import('./flashlight/Flashlight.jsx')
      return { start: () => ({ Overlay, dispose() {} }) }
    }
  }
]
