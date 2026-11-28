import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { createDefaultSettings } from '../../src/backend/settings/definition.js'
import { Settings } from '../../src/backend/settings/interface.js'
import { createUpdateController } from '../../src/main/updates/controller.js'
import * as windowsUpdates from '../../src/main/updates/windows.js'
import {
  acceptsPrereleases,
  domesticDownloads,
  domesticDownloadState,
  internationalDownloads
} from '../../src/shared/contracts/downloads.js'
import { resourceUrl, voiceDownloadSource } from '../../src/backend/setup/download.js'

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

test('Windows 仅接受可信签名绑定的安装地址和摘要', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const encodedKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const info = {
    version: '0.1.0-beta.3',
    files: [
      {
        url: 'https://updates.example.org/dsakiko-0.1.0-beta.3-windows-x64-setup.exe',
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
})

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
