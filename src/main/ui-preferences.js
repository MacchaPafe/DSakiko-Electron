import { z } from 'zod'
import { isQualityPreference } from '../shared/contracts/stage-quality.js'
import { SerialQueue, readJson, requireValue, writeJson } from '../backend/core/support.js'

const fraction = z.number().min(0).max(1)
const id = z.string().min(1).max(300)
const fields = {
  playback: z.strictObject({
    volume: fraction,
    bgmVolume: fraction,
    muted: z.boolean().optional()
  }),
  historySize: z.strictObject({
    width: z.number().positive(),
    height: z.number().positive()
  }),
  navigation: z.strictObject({
    characterId: id.nullable(),
    chatId: id.nullable(),
    tab: z.enum(['single-character', 'scripted-dialogue'])
  }),
  recentModel: z.strictObject({ connectionId: id, modelId: id }),
  outfitVersion: z.enum(['v2', 'v3'])
}

// 旧版严格校验整个偏好文件。新增设备项单独保存，降级后原有音量、导航等仍然可读。
const deviceFields = {
  otherNavigation: fields.navigation,
  toolbarAnchor: z.strictObject({
    x: fraction,
    y: fraction,
    orientation: z.enum(['vertical', 'horizontal']),
    reverse: z.boolean()
  }),
  theme: z.enum(['system', 'light', 'dark']),
  stageLighting: z.boolean(),
  stageQuality: z.custom(isQualityPreference),
  // 配置与开关分键写入，关闭实验只改变 lab.<id>。
  'labOptions.frame-meter': z.strictObject({
    position: z.enum(['left', 'center', 'right']),
    interval: z.union([z.literal(250), z.literal(750), z.literal(2000)]),
    showTime: z.boolean()
  })
}
function deviceField(key) {
  if (Object.hasOwn(deviceFields, key)) return deviceFields[key]
  if (/^lab\.[a-z][a-z0-9-]{0,63}$/.test(key)) return z.boolean()
}

async function readDevice(file) {
  const source = await readJson(file, {})
  const result = {}
  for (const [key, value] of Object.entries(source ?? {})) {
    const parsed = deviceField(key)?.safeParse(value)
    if (parsed?.success) result[key] = parsed.data
  }
  return result
}

/**
 * 桌面偏好归当前安装持有。并发的音量和导航更新由宿主串行合并。
 * @param {string} file 应用数据目录内的界面偏好文件。
 * @returns {{get: () => Promise<object>, set: (key: string, value: unknown) => Promise<void>, flush: () => Promise<void>}} 读取、单项保存和退出前等待写入的接口。
 */
export function createUiPreferences(file) {
  const queue = new SerialQueue()
  const deviceFile = file.replace(/\.json$/, '') + '.device.json'
  const schema = z.strictObject(fields).partial()
  async function read() {
    return schema.parse(await readJson(file, {}))
  }
  return {
    get: () =>
      queue.run('preferences', async () => {
        const legacy = await read()
        try {
          return { ...legacy, ...(await readDevice(deviceFile)) }
        } catch (error) {
          console.error('读取设备偏好失败', error)
          return legacy
        }
      }),
    set(key, value) {
      requireValue(typeof key === 'string', 'invalid_preference')
      const schema = deviceField(key)
      if (schema) {
        const parsed = schema.parse(value)
        return queue.run('preferences', async () => {
          await writeJson(deviceFile, { ...(await readDevice(deviceFile)), [key]: parsed })
        })
      }
      requireValue(Object.hasOwn(fields, key), 'invalid_preference')
      const parsed = fields[key].parse(value)
      return queue.run('preferences', async () => {
        await writeJson(file, { ...(await read()), [key]: parsed })
      })
    },
    flush: () => queue.run('preferences', () => {})
  }
}
