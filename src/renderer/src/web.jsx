import { createRoot } from 'react-dom/client'
import { MonitorSmartphone } from 'lucide-react'
import { parseDeviceLink } from '../../shared/contracts/device-auth.js'
import {
  createDeviceExchange,
  createDeviceSession,
  requestPairing
} from '@/backend/device-session.js'
import { installPlatformHost } from './host/platform.js'
import { createBrowserPlatform } from './host/browser.js'
import { browserIdentity, joinBrowserDevice, browserSigner } from './host/browser-identity.js'
import { Button } from './components/ui/button.jsx'
import './styles/globals.css'
import { installMobileLayout } from './mobile/layout.js'
import './mobile/home.css'
import './mobile/pages.css'

installMobileLayout()

// 配对与连接错误页出现在宿主安装前，亦沿用设备偏好。
try {
  const theme = JSON.parse(window.localStorage.getItem('dsakiko.ui.theme'))
  if (['light', 'dark'].includes(theme)) document.documentElement.dataset.theme = theme
} catch {
  /* 禁用本地存储时沿用系统外观。 */
}
const root = createRoot(document.getElementById('root'))
const exchange = createDeviceExchange(window.location.origin, window.fetch, true)

function deviceName() {
  const ua = navigator.userAgent
  let browser = '浏览器'
  if (/Edg(A|iOS)?\//.test(ua)) browser = 'Edge'
  else if (/Firefox|FxiOS/.test(ua)) browser = 'Firefox'
  else if (/Chrome|CriOS/.test(ua)) browser = 'Chrome'
  else if (ua.includes('Safari/')) browser = 'Safari'
  let system = /Android|iPhone|iPad|Windows|Macintosh|Linux/.exec(ua)?.[0]
  if (system === 'Macintosh') system = navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac'
  return [system, browser].filter(Boolean).join(' · ')
}

/** @param {object} props 连接进度和重试入口。 @returns {import("react").ReactElement} 登录前的唯一页面。 */
export function Connect({ message, retry }) {
  return (
    <main className="grid h-dvh overflow-auto bg-muted p-4">
      <section className="m-auto grid w-full max-w-sm gap-5 rounded-2xl border bg-card p-7 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-medium text-primary">
          <MonitorSmartphone size={19} />
          数字小祥
        </div>
        <h1 className="text-xl font-semibold">连接电脑</h1>
        {message && (
          <p role="status" className="text-sm leading-relaxed">
            {message}
          </p>
        )}
        {retry && (
          <Button variant="outline" onClick={retry}>
            重新连接
          </Button>
        )}
      </section>
    </main>
  )
}

function show(message, options = {}) {
  root.render(<Connect message={message} {...options} />)
}

function reload() {
  window.location.reload()
}

function failed(error, retry = reload) {
  if (error.requiresPairing || ['pairing_expired', 'pairing_conflict'].includes(error.code)) {
    show('连接已失效。请打开电脑上的「设置 → 连接设备」，重新扫码或打开最新的访问链接。')
  } else
    show(
      error.problem?.message ||
        '连接失败。请检查电脑是否已开启网页访问，并允许浏览器保存网站数据。',
      { retry }
    )
}

async function login(record) {
  const { deviceId, serverId } = record
  const session = createDeviceSession({
    deviceId,
    serverId,
    signer: browserSigner(record),
    exchange
  })
  for (;;) {
    try {
      await session.getToken()
      break
    } catch (error) {
      if (error.code !== 'pairing_pending') throw error
      show('请在电脑端确认连接。')
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }
  }
  const guarded = {
    invalidate: session.invalidate,
    async getToken() {
      try {
        return await session.getToken()
      } catch (error) {
        if (error.requiresPairing) failed(error)
        throw error
      }
    }
  }
  installPlatformHost(createBrowserPlatform({ deviceId, serverId, session: guarded }))
  const { mountApp } = await import('./mount.jsx')
  mountApp(root)
}

async function start(url) {
  show('正在检查连接…')
  // 先尝试当前地址已保存的身份。收藏的访问链接即使已经换码，也不必再次申请。
  const saved = await browserIdentity()
  if (saved) {
    try {
      return await login(saved)
    } catch (error) {
      if (!url || !error.requiresPairing) throw error
    }
  }
  let invite
  if (url) {
    try {
      invite = parseDeviceLink(url)
      if (invite.kind !== 'web' || invite.endpoint !== window.location.origin)
        throw new Error('请使用网页邀请。')
    } catch {
      show('访问链接不完整，请从电脑重新复制。')
      return
    }
  }
  if (!invite) {
    show('请打开电脑上的「设置 → 连接设备」，用此浏览器扫码或打开访问链接。', { retry: reload })
    return
  }
  const record = await joinBrowserDevice(
    invite.serverId,
    deviceName(),
    saved?.deviceId,
    (key, name) => requestPairing(exchange, browserSigner(key), invite, name)
  )
  await login(record)
}
// 先从地址栏移除连接码。首次请求中断时，本页的重试按钮还能沿用原链接。
function connect(url) {
  void start(url).catch((error) => failed(error, () => connect(url)))
}

function openPage() {
  const url = window.location.pathname === '/connect' ? window.location.href : null
  if (url || window.location.hash) window.history.replaceState(null, '', '/')
  connect(url)
}
openPage()
