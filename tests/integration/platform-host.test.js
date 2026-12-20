import { expect, test, vi } from 'vitest'
import { renewOnVisible } from '../../src/renderer/src/host/lifecycle.js'
import { createHttpTransport } from '../../src/renderer/src/backend/transport.js'
import { createElectronPlatform } from '../../src/renderer/src/host/electron.js'
import { assetTransfer } from '../../src/renderer/src/host/asset-transfer.js'
import { installPlatformHost } from '../../src/renderer/src/host/platform.js'
import { AttachmentDraft } from '../../src/renderer/src/features/home/attachments.js'
import { HomeFlow } from '../../src/renderer/src/features/home/home-flow.js'
import { MAX_UPLOAD_BYTES } from '../../src/shared/contracts/assets.js'

function fixture(overrides = {}) {
  const view = Object.assign(new EventTarget(), {
    navigator: { platform: 'Win32' },
    document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }),
    dsakikoHost: {
      getBackendConnection: vi.fn(async () => ({ baseUrl: 'test', token: 'local' })),
      getUiPreferences: vi.fn(async () => ({ navigation: { chatId: 'original' } })),
      setUiPreference: vi.fn(async () => {}),
      getRuntimeInfo: async () => ({ platform: 'win32' }),
      getWindowCloseBehavior: async () => 'tray',
      ...overrides
    }
  })
  const createClient = vi.fn(() => ({ close: vi.fn() }))
  return {
    view,
    bridge: view.dsakikoHost,
    host: createElectronPlatform(view, createClient, createHttpTransport),
    createClient
  }
}

test('主页面与预览各自持有连接，同一页面共用诊断身份和单次偏好读取', async () => {
  const { host, bridge, createClient } = fixture()
  const [app, preview] = await Promise.all([host.connection.connect(), host.connection.connect()])
  expect(app).not.toBe(preview)
  expect(createClient.mock.calls[0][0]).not.toHaveProperty('token')
  expect(createClient.mock.calls[0][0].transport.request).toBeTypeOf('function')
  expect(createClient.mock.calls[0][0].clientId).toEqual(createClient.mock.calls[1][0].clientId)
  expect(bridge.getBackendConnection).toHaveBeenCalledTimes(2)
  await Promise.all([host.preferences.load(), host.preferences.load()])
  expect(bridge.getUiPreferences).toHaveBeenCalledOnce()
  expect(host.preferences.backend.getItem('navigation')).toBe('{"chatId":"original"}')
  host.preferences.backend.setItem('navigation', '{"chatId":"new"}')
  expect(bridge.setUiPreference).toHaveBeenCalledWith('navigation', { chatId: 'new' })
  expect(await host.windowControls.getClosePolicy()).toEqual({
    kind: 'configurable',
    behavior: 'tray'
  })
})

test('页面隐藏和宿主窗口共同决定可见性，共享订阅，旧挂载的结果不能覆盖新状态', async () => {
  let emit
  const stop = vi.fn()
  const initial = Promise.withResolvers()
  const { host, view, bridge } = fixture({
    onWindowVisibility: vi.fn((listener) => {
      emit = listener
      return stop
    }),
    getWindowVisibility: vi.fn().mockReturnValueOnce(initial.promise).mockResolvedValue(true)
  })
  const changes = []
  const record = (state) => changes.push(state.visible)
  const leave = host.lifecycle.subscribe(record)
  const leaveOther = host.lifecycle.subscribe(() => {})
  expect(bridge.onWindowVisibility).toHaveBeenCalledOnce()
  view.document.hidden = true
  view.document.dispatchEvent(new Event('visibilitychange'))
  emit(false)
  view.document.hidden = false
  view.document.dispatchEvent(new Event('visibilitychange'))
  leaveOther()
  expect(stop).not.toHaveBeenCalled()
  leave()
  expect(stop).toHaveBeenCalledOnce()
  const close = host.lifecycle.subscribe(record)
  await Promise.resolve()
  initial.resolve(false)
  await Promise.resolve()
  expect(changes).toEqual([true, false, false, true])
  close()
  expect(stop).toHaveBeenCalledTimes(2)
})

test('本机选择器直接导入，附件仅在超过 5 MiB 后走 IPC，原生错误不会重发', async () => {
  const importAttachment = vi.fn(async () => {
    throw new Error('导入失败')
  })
  const { host } = fixture({
    importAttachment,
    importFiles: async () => [],
    saveChatArchive: async () => false
  })
  const uploadFile = vi.fn(async () => ({ asset: { id: 'small' } }))
  const transfers = assetTransfer({ assets: { uploadFile } }, host.files)
  const options = { purpose: 'attachment', draftId: 'draft' }
  expect(await transfers.importFiles(options)).toEqual([])
  expect(await transfers.saveChatArchive({ id: 'archive' })).toBe(false)
  const threshold = 5 * 1024 * 1024
  const small = new File([new Uint8Array(threshold)], 'a')
  await transfers.upload(small, options)
  await expect(transfers.upload(new File([small, 'x'], 'b'), options)).rejects.toThrow('导入失败')
  expect(importAttachment).toHaveBeenCalledOnce()
  expect(uploadFile).toHaveBeenCalledOnce()
  await expect(transfers.upload({ size: MAX_UPLOAD_BYTES + 1 }, options)).rejects.toThrow('64 MiB')
})

test('替代文件选择器按顺序上传，取消后不启动下一项，导出失败也释放租约', async () => {
  const uploadFile = vi.fn(async () => ({ asset: { id: 'a' } }))
  const releaseAccess = vi.fn(async () => {})
  const controller = new AbortController()
  const transfers = assetTransfer(
    {
      assets: { uploadFile, access: async () => ({ url: 'temp', leaseId: 'lease' }), releaseAccess }
    },
    {
      pickFiles: async () => [new File(['a'], '1'), new File(['b'], '2')],
      saveArchiveUrl: async () => {
        throw new Error('存储失败')
      }
    }
  )
  await expect(
    transfers.importFiles(
      { purpose: 'avatar', draftId: 'edit' },
      {
        signal: controller.signal,
        onProgress: ({ completed }) => {
          if (completed === 1) controller.abort()
        }
      }
    )
  ).rejects.toHaveProperty('name', 'AbortError')
  expect(uploadFile).toHaveBeenCalledOnce()
  await expect(transfers.saveChatArchive({ id: 'temp' })).rejects.toThrow('存储失败')
  expect(releaseAccess).toHaveBeenCalledWith('lease')
})

const session = new Map()
const backend = { getItem: () => null }
const testHost = { files: {}, preferences: { backend, device: {} }, session }

test('无桌面桥的主页独立注入后端偏好和草稿，移除待上传附件会取消等待并清理', async () => {
  const draft = Promise.withResolvers()
  const discardDraft = vi.fn(async () => {})
  const uploadFile = vi.fn()
  const client = { assets: { createDraft: () => draft.promise, discardDraft, uploadFile } }
  installPlatformHost(testHost)
  const flow = new HomeFlow(client)
  expect(flow.storage).toBe(backend)
  expect(flow.draftStorage).toBe(session)
  const files = new AttachmentDraft(client)
  files.add([new File(['text'], 'a.txt')])
  files.clear()
  draft.resolve({ draftId: 'new' })
  await vi.waitFor(() => expect(discardDraft).toHaveBeenCalledWith('new'))
  expect(files.getSnapshot()).toEqual([])
  expect(uploadFile).not.toHaveBeenCalled()
})

test('窗口从隐藏恢复时立即续租，切换焦点和卸载后不重复续租', () => {
  let listener
  const lifecycle = {
    getState: () => ({ visible: true }),
    subscribe: (fn) => {
      listener = fn
      fn({ visible: true })
      return () => {
        listener = null
      }
    }
  }
  const assets = { renewResources: vi.fn(async () => []) }
  const leave = renewOnVisible(lifecycle, assets)
  listener({ visible: true, foreground: false })
  listener({ visible: false })
  expect(assets.renewResources).not.toHaveBeenCalled()
  listener({ visible: true })
  listener({ visible: true, foreground: true })
  expect(assets.renewResources).toHaveBeenCalledOnce()
  leave()
  expect(listener).toBe(null)
})

test('转交附件后由当前输入框提示失效，只有用户重试才会重新上传', async () => {
  installPlatformHost(testHost)
  let lost
  let n = 0
  const client = {
    assets: {
      createDraft: async (_, onLost) => {
        lost = onLost
        return { draftId: 'draft' + ++n }
      },
      discardDraft: vi.fn(async () => {}),
      uploadFile: vi.fn(async () => ({
        asset: { id: 'asset' + n },
        name: 'doc.txt',
        mediaType: 'text/plain'
      }))
    }
  }
  const initial = new AttachmentDraft(client)
  const restored = new AttachmentDraft(client)
  initial.add([new File(['text'], 'doc.txt')])
  await vi.waitFor(() => expect(initial.items[0].state).toBe('ready'))
  initial.transferTo(restored)
  const notify = vi.fn()
  restored.subscribe(notify)
  const previous = lost
  lost()
  expect(restored.items[0].state).toBe('failed')
  expect(notify).toHaveBeenCalledOnce()
  expect(client.assets.uploadFile).toHaveBeenCalledOnce()
  await restored.import(restored.items[0])
  previous()
  expect(restored.items[0]).toMatchObject({
    state: 'ready',
    attachment: { asset: { id: 'asset2' } }
  })
  expect(client.assets.uploadFile).toHaveBeenCalledTimes(2)
  restored.clear()
  lost()
  expect(restored.items).toEqual([])
})

test('桌面轻量后台只交接已保存的文字和阅读进度，附件和未提交编辑保留原窗口', async () => {
  const session = new Map()
  const view = {
    sessionStorage: {
      get length() {
        return session.size
      },
      key: (i) => [...session.keys()][i],
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, value),
      removeItem: (key) => session.delete(key)
    },
    navigator: { platform: 'MacIntel' },
    document: { hidden: false, hasFocus: () => false },
    dsakikoHost: {
      takeWindowSession: vi.fn(async () => [
        ['dsakiko.home.draft.v1.new:null', '正文'],
        ['reading.t', '{}']
      ]),
      getBackendConnection: async () => ({}),
      onPrepareRelease: (get) => get
    }
  }
  const host = createElectronPlatform(
    view,
    () => ({}),
    () => ({})
  )
  await Promise.all([host.connection.connect(), host.connection.connect()])
  expect(view.dsakikoHost.takeWindowSession).toHaveBeenCalledOnce()
  const flow = new HomeFlow({}, { draftStorage: host.session, storage: null })
  flow.state.loading = false
  expect(flow.input().text).toBe('正文')
  session.set('other', '不可带入')
  const prepare = host.windowControls.onPrepareRelease(() => flow.canReleaseWindow())
  expect(prepare()).toEqual([
    ['dsakiko.home.draft.v1.new:null', '正文'],
    ['reading.t', '{}']
  ])
  flow.input().attachments.items.push({})
  expect(prepare()).toBeNull()
  flow.input().attachments.items.pop()
  flow.activeEdits.set('x', {})
  expect(prepare()).toBeNull()
  flow.activeEdits.clear()
  session.clear()
  expect(prepare()).toBeNull()
})
