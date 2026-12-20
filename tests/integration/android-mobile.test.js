import { afterEach, expect, test, vi } from 'vitest'
import { installBridge, withUpload } from '../../src/renderer/src/android/bridge.js'
import {
  androidLifecycle,
  replyAlerts,
  updateWindow,
  watchReconnect
} from '../../src/renderer/src/android/window.js'
import { installPlatformHost } from '../../src/renderer/src/host/platform.js'
import { HomeFlow } from '../../src/renderer/src/features/home/home-flow.js'
import { Buffer } from 'node:buffer'

afterEach(() => vi.unstubAllGlobals())

function environment() {
  const commands = []
  const bridge = {
    postMessage(text) {
      const input = JSON.parse(text)
      commands.push(input)
      const value = input.op === 'beginUpload' ? 'staging' : true
      queueMicrotask(() => bridge.onmessage({ data: JSON.stringify({ id: input.id, value }) }))
    }
  }
  const style = new Map()
  const marks = new Set()
  const documentElement = {
    style: { setProperty: (k, v) => style.set(k, v) },
    toggleAttribute: (k, on) => (on ? marks.add(k) : marks.delete(k))
  }
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { Sakiko: bridge, devicePixelRatio: 3.75 })
  )
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true, documentElement })
  )
  installBridge(bridge, updateWindow)
  const emit = (message) => bridge.onmessage({ data: JSON.stringify(message) })
  return { emit, commands, style, marks }
}

test('安全区使用 CSS 像素，转到横屏时清掉旧系统栏与键盘标志', () => {
  const { emit, style, marks } = environment()
  emit({ insets: { top: 161, keyboard: true } })
  expect(style.get('--safe-t')).toBe('43px')
  expect(marks.has('data-keyboard')).toBe(true)
  emit({ insets: { right: 161, keyboard: false } })
  expect(style.get('--safe-t')).toBe('0px')
  expect(style.get('--safe-r')).toBe('43px')
  expect(marks.has('data-keyboard')).toBe(false)
})

test('回复只在同一运行实例的活动轮次完成时提示，后台停绘，恢复不补发通知', () => {
  const { emit, commands } = environment()
  const lifecycle = androidLifecycle()
  const visible = []
  const off = lifecycle.subscribe((s) => visible.push(s.visible))
  const storage = new Map()
  const drafts = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  }
  installPlatformHost({ drafts, alerts: replyAlerts, preferences: { backend: drafts } })
  const flow = new HomeFlow({})
  flow.state.target = { chatId: 'a', tab: 'single-character' }
  flow.setDraft('未发送的消息')
  flow.input().attachments.attachExisting({ name: 'hello.txt', asset: { id: 'test' } })
  const restored = new HomeFlow({})
  restored.state.target = flow.state.target
  expect(restored.input().text).toBe('未发送的消息')
  expect(restored.input().attachments.items[0]).toMatchObject({
    name: 'hello.txt',
    state: 'missing'
  })
  expect(restored.input({ chatId: 'b' }).text).toBe('')
  const snapshot = {
    runtimeId: 'run',
    chat: { id: 'a', turns: [] },
    revision: 1,
    activeTurnId: 'turn'
  }
  flow.acceptSnapshot(snapshot, true)
  emit({ visible: false, alerts: true })
  const finished = {
    ...snapshot,
    revision: 2,
    activeTurnId: null,
    executions: [{ turnId: 'turn', state: 'finished' }]
  }
  flow.acceptSnapshot(finished, true)
  flow.acceptSnapshot(finished, true)
  emit({ visible: true, alerts: true })
  flow.acceptSnapshot({ ...snapshot, revision: 3 }, true)
  flow.acceptSnapshot({ ...finished, revision: 4 }, true)
  emit({ visible: false, alerts: false })
  replyAlerts.completed()
  emit({ visible: true })
  off()
  expect(visible).toEqual([true, false, true, false, true])
  expect(commands.map((c) => c.op)).toEqual(['reply'])
})

test('分块暂存附件，命令仅提交一次，取消时清除临时文件', async () => {
  const { commands } = environment()
  vi.stubGlobal(
    'FileReader',
    class {
      async readAsDataURL(blob) {
        this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
        this.onload()
      }
    }
  )
  const file = new Blob(['a'.repeat(410000)])
  const submit = vi.fn(async () => true)
  await withUpload(file, null, submit)
  expect(submit).toHaveBeenCalledExactlyOnceWith('staging')
  expect(commands.filter((c) => c.op === 'appendUpload').map((c) => c.offset)).toEqual([
    0, 196608, 393216
  ])
  expect(commands.at(-1).op).toBe('discardUpload')
  const controller = new AbortController()
  controller.abort()
  await expect(withUpload(file, controller.signal, submit)).rejects.toThrow()
  expect(submit).toHaveBeenCalledTimes(1)
  expect(commands.at(-1).op).toBe('discardUpload')
})

test('网络恢复只提前唤醒前台自动重连，主动断开和只读副本不重试', () => {
  const { emit } = environment()
  const computer = { offline: true, automatic: true, retained: false }
  const retry = vi.fn()
  const stop = watchReconnect(computer, retry)
  const network = () => emit({ networkAvailable: true })
  network()
  expect(retry).toHaveBeenCalledTimes(1)
  document.hidden = true
  network()
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  expect(retry).toHaveBeenCalledTimes(2)
  computer.automatic = false
  network()
  computer.automatic = true
  computer.retained = true
  network()
  computer.retained = false
  computer.offline = false
  network()
  stop()
  computer.offline = true
  network()
  expect(retry).toHaveBeenCalledTimes(2)
})
