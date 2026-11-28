import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, test } from 'vitest'
import { verifyWindowsUpdate } from '../../src/main/updates/windows.js'
import {
  acceptsPrereleases,
  domesticDownloads,
  domesticDownloadState,
  internationalDownloads
} from '../../src/shared/contracts/downloads.js'
import { resourceUrl, voiceDownloadSource } from '../../src/backend/setup/download.js'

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
  expect(verifyWindowsUpdate(envelope, encodedKey)).toEqual(info)
  info.files[0].url = 'https://example.org/replaced.exe'
  expect(() =>
    verifyWindowsUpdate(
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

test('语音国际镜像从 Hugging Face 取基础权重，从 R2 取角色音色', () => {
  const weight = voiceDownloadSource('gsv', 'huggingface')
  const voice = voiceDownloadSource('voices', 'huggingface')
  expect(resourceUrl(weight, 'pretrained_models/model.pth')).toMatch(/^https:\/\/huggingface\.co\//)
  expect(voice).toBe('voices-r2')
  expect(voiceDownloadSource('asr', 'huggingface')).toBe('asr')
  expect(voiceDownloadSource('runtimes', 'huggingface')).toBe('runtimes')
})
