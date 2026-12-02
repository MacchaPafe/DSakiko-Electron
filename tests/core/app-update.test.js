import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { createDefaultSettings } from '../../src/backend/settings/definition.js'
import { Settings } from '../../src/backend/settings/interface.js'
import { createUpdateController } from '../../src/main/updates/controller.js'
import * as sparklePackage from 'electron-sparkle-updater'
import * as windowsUpdates from '../../src/main/updates/windows.js'
import {
  acceptsPrereleases,
  domesticDownloads,
  domesticDownloadState,
  internationalDownloads
} from '../../src/shared/contracts/downloads.js'
import { resourceUrl, voiceDownloadSource } from '../../src/backend/setup/download.js'

vi.mock('electron-sparkle-updater', () => ({ loadSparkleBridgeForApp: vi.fn() }))

test('已打包的应用启动和手动检查时都读取下载设置并选择更新渠道', async () => {
  const snapshot = createDefaultSettings()
  snapshot.downloads.update = 'github'
  snapshot.downloads.prerelease = true
  const settings = new Settings({ directory: '.', assets: { registerOwnerReader() {} } })
  vi.spyOn(settings, 'state').mockResolvedValue({ settings: snapshot })
  const updater = new EventEmitter()
  updater.checkForUpdates = async () => {
    updater.emit('update-not-available')
    return null
  }
  const createUpdater = vi.spyOn(windowsUpdates, 'createWindowsUpdater').mockReturnValue(updater)
  const controller = createUpdateController({
    app: { getVersion: () => '0.1.0', isPackaged: true },
    settings,
    config: { github: 'https://example.org/', windowsPublicKey: 'test-key' },
    notify() {},
    quit() {},
    platform: 'win32'
  })

  try {
    await controller.start()
    await vi.waitFor(() => expect(controller.snapshot().phase).toBe('current'))
    expect(createUpdater).toHaveBeenNthCalledWith(
      1,
      'https://example.org/beta/windows-x64/update.json',
      'test-key'
    )

    snapshot.downloads.prerelease = false
    await controller.check()
    expect(controller.snapshot().phase).toBe('current')
    expect(createUpdater).toHaveBeenNthCalledWith(
      2,
      'https://example.org/stable/windows-x64/update.json',
      'test-key'
    )
  } finally {
    controller.stop()
    createUpdater.mockRestore()
  }
})

test.each(['dsakiko', 'dsakiko-next'])(
  'Windows 仅接受可信签名绑定的 %s 安装地址和摘要',
  (prefix) => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const encodedKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const info = {
      version: '0.1.0-beta.3',
      files: [
        {
          url: `https://updates.example.org/${prefix}-0.1.0-beta.3-windows-x64-setup.exe`,
          size: 1,
          sha512: createHash('sha512').update('a').digest('base64')
        }
      ]
    }
    const payload = Buffer.from(JSON.stringify(info))
    const envelope = {
      payload: payload.toString('base64'),
      signature: sign(null, payload, privateKey).toString('base64')
    }
    expect(windowsUpdates.verifyWindowsUpdate(envelope, encodedKey)).toEqual(info)
    info.files[0].url = 'https://example.org/replaced.exe'
    expect(() =>
      windowsUpdates.verifyWindowsUpdate(
        { ...envelope, payload: Buffer.from(JSON.stringify(info)).toString('base64') },
        encodedKey
      )
    ).toThrow('更新清单签名无效')
  }
)

test('混合镜像保留三项独立设置，已保存的预发布选择优先于版本默认值', () => {
  expect(domesticDownloadState(domesticDownloads)).toBe(true)
  expect(domesticDownloadState(internationalDownloads)).toBe(false)
  expect(domesticDownloadState({ ...domesticDownloads, update: 'github' })).toBe('mixed')
  expect(acceptsPrereleases(null, '0.1.0-beta.3')).toBe(true)
  expect(acceptsPrereleases(null, '0.1.0')).toBe(false)
  expect(acceptsPrereleases(false, '0.1.0-beta.3')).toBe(false)
  expect(acceptsPrereleases(true, '0.1.0')).toBe(true)
})

test('Hugging Face 设置只改变 GPT-SoVITS 基础权重的下载来源', () => {
  const weight = voiceDownloadSource('gsv', 'huggingface')
  const voice = voiceDownloadSource('voices', 'huggingface')
  expect(resourceUrl(weight, 'pretrained_models/model.pth')).toMatch(/^https:\/\/huggingface\.co\//)
  expect(resourceUrl(voice, 'release.json')).toMatch(/^https:\/\/www\.modelscope\.cn\//)
  expect(voiceDownloadSource('asr', 'huggingface')).toBe('asr')
  expect(voiceDownloadSource('runtimes', 'huggingface')).toBe('runtimes')
})

function updateFixture(options = {}) {
  const downloads = { update: 'cdn', prerelease: true, ...options.downloads }
  const quit = vi.fn()
  const controller = createUpdateController({
    app: { getVersion: () => '0.1.0-beta.4', isPackaged: true },
    settings: { get: async () => ({ downloads }) },
    config: {
      cdn: 'https://cdn.example/',
      github: 'https://github.example/',
      windowsPublicKey: 'test-key',
      sparklePublicKey: 'test-key'
    },
    notify() {},
    quit,
    platform: 'win32',
    ...options.controller
  })
  return { downloads, controller, quit }
}

function updateAttempt({ version, releaseNotes, error, ready = false } = {}) {
  const updater = new EventEmitter()
  updater.quitAndInstall = vi.fn()
  updater.checkForUpdates = async () => {
    if (version) updater.emit('update-available', { version, releaseNotes })
    if (!version && !error) updater.emit('update-not-available')
    if (ready) updater.emit('update-downloaded', { version })
    if (error) throw error
    return null
  }
  return updater
}

test('R2 完整包失败后用同渠道 GitHub 的下载结果安装', async () => {
  const { controller, downloads, quit } = updateFixture()
  const github = updateAttempt({ version: '0.1.0-beta.6', releaseNotes: '## 新版', ready: true })
  const create = vi
    .spyOn(windowsUpdates, 'createWindowsUpdater')
    .mockReturnValueOnce(updateAttempt({ version: '0.1.0-beta.5', error: new Error('HTTP 503') }))
    .mockReturnValueOnce(github)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await controller.check()
    expect(create.mock.calls).toEqual([
      ['https://cdn.example/beta/windows-x64/update.json', 'test-key'],
      ['https://github.example/beta/windows-x64/update.json', 'test-key', '0.1.0-beta.5']
    ])
    expect(controller.snapshot()).toMatchObject({
      phase: 'ready',
      version: '0.1.0-beta.6',
      source: 'github',
      releaseNotes: '## 新版',
      error: null
    })
    await controller.install()
    expect(quit).toHaveBeenCalledOnce()
    expect(controller.installAfterCleanup()).toBe(true)
    expect(github.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(downloads.update).toBe('cdn')
    expect(warn).toHaveBeenCalledOnce()
  } finally {
    controller.stop()
    warn.mockRestore()
    create.mockRestore()
  }
})

test('已知 R2 目标时拒绝较旧的 GitHub 更新', async () => {
  const { controller } = updateFixture()
  const create = vi
    .spyOn(windowsUpdates, 'createWindowsUpdater')
    .mockReturnValueOnce(
      updateAttempt({ version: '0.1.0-beta.6', error: new Error('安装包下载失败') })
    )
    .mockReturnValueOnce(updateAttempt({ version: '0.1.0-beta.5', ready: true }))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await controller.check()
    expect(controller.snapshot()).toMatchObject({
      phase: 'error',
      error: expect.stringMatching(/安装包下载失败.*GitHub.*beta\.6/)
    })
  } finally {
    controller.stop()
    warn.mockRestore()
    create.mockRestore()
  }
})

test.each(['current', 'candidate', 'github'])(
  '正常无更新、候选验收及 GitHub 首选只检查一次（%s）',
  async (mode) => {
    const previousCandidate = process.env.DSAKIKO_UPDATE_CANDIDATE
    if (mode === 'candidate') process.env.DSAKIKO_UPDATE_CANDIDATE = '1-2'
    const { controller } = updateFixture({
      downloads: { update: mode === 'github' ? 'github' : 'cdn' }
    })
    const error = mode === 'current' ? undefined : new Error('更新索引错误')
    const create = vi
      .spyOn(windowsUpdates, 'createWindowsUpdater')
      .mockReturnValue(updateAttempt({ error }))
    try {
      await controller.check()
      expect(create).toHaveBeenCalledOnce()
      if (mode === 'candidate') expect(create.mock.calls[0][0]).toContain('/candidates/1-2/cdn/')
      expect(controller.snapshot().phase).toBe(error ? 'error' : 'current')
    } finally {
      if (previousCandidate === undefined) delete process.env.DSAKIKO_UPDATE_CANDIDATE
      else process.env.DSAKIKO_UPDATE_CANDIDATE = previousCandidate
      controller.stop()
      create.mockRestore()
    }
  }
)

test.each([true, false])(
  '只有两个同渠道索引都缺失时显示暂无可用更新（%s）',
  async (mirrorMissing) => {
    const missing = Object.assign(new Error('HTTP 404'), {
      problem: { code: 'update_feed_missing' }
    })
    const create = vi
      .spyOn(windowsUpdates, 'createWindowsUpdater')
      .mockReturnValueOnce(updateAttempt({ error: missing }))
      .mockReturnValueOnce(updateAttempt({ error: mirrorMissing ? missing : new Error('timeout') }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { controller } = updateFixture({ downloads: { prerelease: false } })
    try {
      await controller.check()
      expect(create.mock.calls.every(([url]) => url.includes('/stable/'))).toBe(true)
      expect(controller.snapshot().phase).toBe(mirrorMissing ? 'empty' : 'error')
    } finally {
      controller.stop()
      warn.mockRestore()
      create.mockRestore()
    }
  }
)

test('macOS 终态失败后重新初始化镜像并等待实际下载会话', async () => {
  let callback
  let source
  const bridge = {
    init: vi.fn(({ appcastUrl }) => {
      source = appcastUrl
      return true
    }),
    setEventHandler(handler) {
      callback = handler
    },
    setAutomaticChecks() {},
    discardDownloadedUpdate: vi.fn(),
    installUpdateNow: vi.fn(),
    checkForUpdates() {
      queueMicrotask(() => {
        if (source.startsWith('https://cdn.')) {
          callback({ type: 'update-available', version: '0.1.0-beta.5', releaseNotes: '首选镜像' })
          callback({ type: 'error', message: '完整包失败' })
        } else {
          callback({
            type: 'update-downloaded',
            version: '0.1.0-beta.5',
            releaseNotes: '恢复的更新'
          })
        }
      })
    }
  }
  const loader = sparklePackage.loadSparkleBridgeForApp.mockResolvedValue(bridge)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const transport = vi.fn()
  const { controller } = updateFixture({ controller: { platform: 'darwin', fetch: transport } })
  try {
    await controller.check()
    expect(controller.snapshot()).toMatchObject({
      phase: 'ready',
      source: 'github',
      releaseNotes: '恢复的更新'
    })
    expect(bridge.init.mock.calls.map(([options]) => options.appcastUrl)).toEqual([
      'https://cdn.example/beta/macos-arm64/appcast.xml',
      'https://github.example/beta/macos-arm64/appcast.xml'
    ])
    expect(transport).not.toHaveBeenCalled()
    await controller.install()
    expect(bridge.installUpdateNow).toHaveBeenCalledOnce()
  } finally {
    controller.stop()
    loader.mockReset()
    warn.mockRestore()
  }
})
