import { useSyncExternalStore } from 'react'
import { platformHost } from '../../../host/platform.js'

const key = 'labOptions.frame-meter'
const listeners = new Set()
function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function read() {
  try {
    return platformHost().preferences.device.getItem(key)
  } catch {
    return null
  }
}

/** @typedef {{position:'left'|'center'|'right',interval:number,showTime:boolean}} FrameOptions 帧率显示位置、采样毫秒数和平均帧时间。 */

/** @returns {FrameOptions} 读取设备设置，浏览器中的异常值回落到默认配置。 */
export function useFrameOptions() {
  const raw = useSyncExternalStore(subscribe, read)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    /* 不完整的站点数据按默认值显示。 */
  }
  return {
    position: ['left', 'center', 'right'].includes(data?.position) ? data.position : 'left',
    interval: [250, 750, 2000].includes(data?.interval) ? data.interval : 750,
    showTime: data?.showTime === true
  }
}

/** @param {FrameOptions} options 当前设备的显示选项。 @returns {Promise<void>} 保存后同步通知设置页和已运行的舞台组件。 */
export async function saveFrameOptions(options) {
  await platformHost().preferences.device.saveItem(key, JSON.stringify(options))
  for (const notify of listeners) notify()
}
