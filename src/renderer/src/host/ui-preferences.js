/**
 * @param {{read:()=>Promise<object>, write:(key:string,value:unknown)=>Promise<void>}} persistence 单项写入，不回写整份缓存。
 * @returns {import('./platform.js').PlatformHost['preferences']} 桌面目前只连接本机，两个作用域沿用原文件和键名。
 */
export function createUiPreferences({ read, write }) {
  let values = {}
  let loading
  function load() {
    loading ??= read()
      .then((result) => {
        // 启动读取期间若有本地写入，以页面的新值为准。
        values = { ...result, ...values }
      })
      .catch((error) => console.error('读取界面偏好失败', error?.stack ?? error))
    return loading
  }
  const store = {
    getItem(key) {
      return Object.hasOwn(values, key) ? JSON.stringify(values[key]) : null
    },
    setItem(key, value) {
      const next = JSON.parse(value)
      values[key] = next
      void write(key, next).catch((error) =>
        console.error('保存界面偏好失败', error?.stack ?? error)
      )
    }
  }
  return { load, device: store, backend: store }
}
