import { Activity, Timer } from 'lucide-react'

/** @type {import('./runtime.js').Experiment[]} 发布构建不引入试验样例及其动态模块。 */
export const experiments =
  import.meta.env.DEV || import.meta.env.MODE === 'labs-test'
    ? [
        {
          id: 'frame-meter',
          title: '舞台帧率',
          Icon: Activity,
          loadSettings: () => import('./samples/FrameMeterSettings.jsx'),
          scope: 'device',
          activation: 'immediate',
          defaultEnabled: false,
          description: '同时显示 Live2D 舞台的绘制帧率和页面的动画回调频率。',
          load: () => import('./samples/frame-meter.jsx')
        },
        {
          id: 'startup-time',
          title: '启动计时',
          Icon: Timer,
          scope: 'device',
          activation: 'restart',
          defaultEnabled: false,
          description: '下次打开主页时显示从页面加载到进入主页所用的时间。',
          load: () => import('./samples/startup-time.jsx')
        }
      ]
    : []
