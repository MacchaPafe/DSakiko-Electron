import { createResourceCache } from './resource-cache.js'
import { providerPresets } from '../../../shared/contracts/llm-providers.js'
import { createLifecycle } from './lifecycle.js'
import { createHttpTransport } from '@/backend/transport.js'
import { createBackendClient } from '@/backend/client.js'

function pickFiles({ extensions, single }) {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = !single
    input.accept = (extensions ?? []).map((ext) => '.' + ext.replace(/^\./, '')).join(',')
    input.onchange = () => resolve(Array.from(input.files))
    input.oncancel = () => resolve([])
    input.click()
  })
}

function download(blob, name) {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  return true
}
async function openExternal(url) {
  if (!['https:', 'http:'].includes(new URL(url).protocol)) throw new Error('链接无效。')
  window.open(url, '_blank', 'noopener,noreferrer')
}

function scoped(storage, prefix) {
  return {
    getItem: (key) => storage.getItem(prefix + key),
    setItem: (key, value) => storage.setItem(prefix + key, value),
    saveItem: async (key, value) => storage.setItem(prefix + key, value),
    removeItem: (key) => storage.removeItem(prefix + key)
  }
}

async function writeText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const field = document.createElement('textarea')
  field.value = text
  field.style.position = 'fixed'
  field.style.opacity = '0'
  const focused = document.activeElement
  document.body.append(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw new Error('浏览器未允许复制。')
  } finally {
    field.remove()
    focused?.focus()
  }
}

/** @param {object} options 当前页面完成认证的身份。 @returns {import('./platform.js').PlatformHost} 只提供浏览器可用能力。 */
export function createBrowserPlatform({ serverId, deviceId, session }) {
  const prefix = 'dsakiko.' + serverId + '.'
  const local = window.localStorage
  const media = navigator.mediaDevices?.getUserMedia
    ? { requestMicrophone: () => navigator.mediaDevices.getUserMedia({ audio: true }) }
    : undefined
  return {
    connection: {
      async connect() {
        const transport = createHttpTransport({
          baseUrl: window.location.origin,
          session,
          web: true
        })
        return createBackendClient({ transport, clientId: deviceId, eventInstance: 'page' })
      }
    },
    lifecycle: createLifecycle({
      view: window,
      page: document,
      readVisible: async () => true,
      watchVisible: () => () => {}
    }),
    restart: { kind: 'page', run: async () => window.location.reload() },
    preferences: {
      load: async () => {},
      device: scoped(local, 'dsakiko.ui.'),
      backend: scoped(local, prefix)
    },
    session: scoped(window.sessionStorage, prefix),
    cache: scoped(local, prefix + 'cache.'),
    resourceCache: createResourceCache(serverId),
    shortcutModifier: /^mac/i.test(navigator.platform) ? 'meta' : 'ctrl',
    clipboard: { writeText },
    media,
    links: {
      openExternal,
      openProviderKeyPage: (id) =>
        openExternal(providerPresets.find((item) => item.id === id)?.keyPage)
    },
    files: {
      pickFiles,
      async saveArchiveUrl(url) {
        if (new URL(url).origin !== window.location.origin) throw new Error('对话归档地址无效。')
        const response = await fetch(url, { redirect: 'error' })
        if (!response.ok) throw new Error('归档下载失败，请重新导出。')
        return download(await response.blob(), '对话.dsakiko-chat.zip')
      },
      async saveDiagnosticJson({ filename, content }) {
        return download(new Blob([content], { type: 'application/json' }), filename)
      }
    }
  }
}
