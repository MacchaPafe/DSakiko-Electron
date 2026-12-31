import { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ChevronDown, Laptop, Pencil, QrCode, Unplug, X } from 'lucide-react'
import { connectionSamples } from './connectivity.js'
import { AndroidUpdates } from './AndroidUpdates.jsx'
import { formatBytes } from '../features/setup/presentation.js'
import { installHomeCopy } from './home-copy.js'
import './offline.css'
import { StageStorage } from './StageStorage.jsx'
import { LocalLooks } from './OfflineStage.jsx'
import { OfflineStatus, PendingText } from './OfflineHistory.jsx'
import { createStageLibrary } from './stage-library.js'
import { createPhoneHistory } from './phone-history.js'
import { ComputerName, Computers } from './Computers.jsx'
import { parseDeviceLink } from '../../../shared/contracts/device-auth.js'
import { useMobileBack } from '../mobile/use-mobile-back.js'
import { installMobileLayout } from '../mobile/layout.js'
import { installPlatformHost, platformHost } from '../host/platform.js'
import { createBrowserPlatform } from '../host/browser.js'
import { createBackendClient } from '@/backend/client.js'
import { applyProtocol, androidTransport, installBridge, native } from './bridge.js'
import { installPredictiveBack } from './predictive-back.js'
import { installCompatibility } from './compat.js'
import logo from '../assets/welcome/logo.svg'
import wordmark from '../assets/welcome/wordmark.svg'
import '../styles/globals.css'
import '../mobile/home.css'
import '../mobile/pages.css'
import './connect.css'

import {
  androidLifecycle,
  updateWindow,
  watchPalette,
  watchReconnect,
  replyAlerts
} from './window.js'

installBridge(window.Sakiko, updateWindow)
installCompatibility()
installMobileLayout()
const root = createRoot(document.getElementById('root'))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let webviewVersion
let leaving = false
function disconnect(error) {
  if (leaving) return
  leaving = true
  if (error?.message) sessionStorage.setItem('android-error', error.message)
  // WebView 的普通重载可能被导航策略拦截，由宿主结束旧页面并重新打开包内入口。
  window.Sakiko.postMessage(JSON.stringify({ op: 'disconnect' }))
}

function expired(invite) {
  return invite.expiresAt <= Date.now()
}
function machineKey(info) {
  return 'dsakiko.' + info.serverId + '.' + info.fingerprint + '.nickname'
}
function named(info) {
  return { ...info, nickname: localStorage.getItem(machineKey(info)) }
}

async function prepare(info) {
  const host = createBrowserPlatform({ ...info, serverId: info.serverId + '.' + info.fingerprint })
  host.lifecycle = androidLifecycle()
  host.alerts = replyAlerts
  host.drafts = host.preferences.backend
  host.files.saveDiagnosticJson = ({ filename, content }) => native('export', { filename, content })
  host.files.saveArchiveUrl = (url) => native('export', { url })
  host.computer = {
    Menu: ComputerMenu,
    fingerprint: info.fingerprint,
    serverId: info.serverId,
    automatic: true,
    offline: false,
    Updates: AndroidUpdates,
    webviewVersion,
    retained: info.retained,
    disconnect: () => disconnect(),
    name: named(info).nickname || (info.name?.includes(':') ? '我的电脑' : info.name) || '我的电脑'
  }
  window.addEventListener('android-nickname', ({ detail }) => {
    host.computer.name = detail
  })
  window.addEventListener('android-computer', ({ detail }) => {
    if (detail && !named(info).nickname)
      host.computer.name = detail.includes(':') ? '我的电脑' : detail
  })
  host.enterStoryDisplay = () => {
    void native('story', { active: true })
    return () => void native('story', { active: false })
  }
  host.links.openExternal = (url) => native('link', { url })
  const library = createStageLibrary(info, host.resourceCache)
  library.history = createPhoneHistory(info, host.drafts)
  library.Storage = StageStorage
  library.Status = OfflineStatus
  library.PendingText = PendingText
  library.Looks = LocalLooks
  await Promise.all([library.open(true), library.history.open()])
  host.offline = library
  return host
}

async function offline(info, automatic = false) {
  const host = await prepare(info)
  if (
    automatic &&
    !host.offline.getSnapshot().index.roles.length &&
    !host.offline.history.current().time
  )
    return false
  host.computer.offline = true
  host.computer.disconnectedAt = performance.now()
  host.computer.automatic = automatic
  await mount(info, host)
  return true
}

// 原生 dialog 会把遮罩事件派发给自身，面板内部留白仍算面板的一部分。
function outsideSheet(event) {
  if (event.target !== event.currentTarget) return false
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right
}

function ComputerMenu({ connected, stage }) {
  const [initial, show] = useState(null)
  const dialog = useRef(null)
  const press = useRef(null)
  const { computer } = platformHost()
  useLayoutEffect(() => {
    if (!initial) return
    const sheet = dialog.current
    sheet.showModal()
    // 旧版 WebView 不支持 @starting-style，先让浏览器计算弹窗和遮罩的起始位置。
    sheet.getBoundingClientRect()
    sheet.dataset.visible = ''
    const controller = stage?.current
    controller?.setObscured(true, 'computer')
    return () => controller?.setObscured(false, 'computer')
  }, [initial, stage])
  const open = useCallback(async () => {
    show({ ...(await native('computers')), active: '', owner: computer })
  }, [computer])
  useEffect(() => {
    window.addEventListener('android-switch', open)
    return () => window.removeEventListener('android-switch', open)
  }, [open])
  const close = useCallback(async () => {
    const sheet = dialog.current
    if (!sheet?.hasAttribute('data-visible')) return
    delete sheet.dataset.visible
    sheet.querySelector('.android-welcome').inert = true
    // 保留模态层直到过渡结束，防止触摸穿透。减少动态效果时没有需要等待的动画。
    await Promise.allSettled(sheet.getAnimations().map((animation) => animation.finished))
    if (dialog.current !== sheet) return
    sheet.close()
    show(null)
  }, [])
  function startPress(event) {
    press.current =
      event.isPrimary && event.button === 0 && outsideSheet(event)
        ? { x: event.clientX, y: event.clientY }
        : null
  }
  function tapBackdrop(event) {
    const start = press.current
    press.current = null
    if (!start || !outsideSheet(event)) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) return
    // 复用「返回舞台」的忙碌保护，不能在交接或等待配对时抛下进行中的请求。
    event.currentTarget.querySelector('.pc-close')?.click()
  }
  function cancelSheet(event) {
    event.preventDefault()
    const sheet = dialog.current
    if (!sheet.hasAttribute('data-visible')) return
    const back =
      sheet.querySelector('.android-status button,.pc-back') ??
      sheet.querySelector('.pc-back,.pc-close')
    back?.click()
  }
  return (
    <>
      <button type="button" className="android-pc" aria-label="切换电脑" onClick={open}>
        <Laptop size={16} />
        <span>{computer.name}</span>
        <small>{connected ? '已连接' : '离线'} 〉</small>
      </button>
      {initial && (
        <dialog
          className="computer-sheet computer-menu"
          ref={dialog}
          aria-label="切换电脑"
          onPointerDown={startPress}
          onClick={tapBackdrop}
          onCancel={cancelSheet}
        >
          <Welcome initial={initial} dismiss={close} />
        </dialog>
      )}
    </>
  )
}

async function mount(info, existing) {
  const { mountApp } = await import('../mount.jsx')
  const host = existing ?? (await prepare(info))
  const pc = host.computer
  host.resourceCache = host.offline.cache
  pc.onCompatibility = host.offline.setLegacy
  pc.onCapabilities = (caps) => {
    host.offline.setCapabilities(caps)
    const key = 'offline-text-supported'
    const supported =
      caps.has('conditional-text') && caps.has('submission-receipt') && caps.has('offline-history')
    try {
      if (supported) host.drafts.setItem(key, '1')
      else host.drafts.removeItem(key)
    } catch {
      /* 偏好存储不可写时，只使用当前协商结果。 */
    }
  }
  if (existing && host.drafts.getItem('offline-text-supported') === '1')
    host.offline.history.setCapabilities(new Set(['conditional-text', 'submission-receipt']))
  if (!existing) applyProtocol(pc, info.protocol)
  host.connection.connect = async () => {
    // 一个业务客户端只持久化一次，重连使用该实例内的尝试序号。仅离线保留的记录不能接管连接。
    const eventInstance = pc.retained
      ? undefined
      : await native('eventInstance', {
          serverId: info.serverId,
          deviceId: info.deviceId
        })
    const client = createBackendClient({
      eventInstance,
      transport: androidTransport(info.serverId, disconnect, host.computer),
      clientId: info.deviceId
    })
    installHomeCopy(client, host.offline, pc)
    let first = true
    client.observeConnection(({ connected, problem }) => {
      if (first && !problem && !connected) return
      first = false
      pc.offline = !connected
      if (problem?.code === 'connection_replaced') {
        pc.automatic = false
        pc.issue = problem.code
        pc.problem = problem.message
      }
      if (connected) pc.disconnectedAt = undefined
      else pc.disconnectedAt ??= performance.now()
      if (connected) {
        pc.problem = ''
        pc.issue = ''
      }
      if (pc.retained || !pc.automatic) host.offline.history.suspend()
    })
    pc.reconnect = async () => {
      if (pc.retained) return window.dispatchEvent(new Event('android-switch'))
      await permission()
      // 只有用户明确要求重新连接，才创建新的页面实例接管。系统唤醒不参与争抢。
      if (pc.issue === 'connection_replaced') {
        window.Sakiko.postMessage(JSON.stringify({ op: 'handoff' }))
        return
      }
      pc.automatic = true
      pc.problem = pc.issue = ''
      await native('routeReset')
      client.retryConnection()
    }
    host.offline.attach(client, pc)
    const stopWatching = watchReconnect(pc, client.retryConnection)
    const close = client.close.bind(client)
    client.close = () => {
      stopWatching()
      host.offline.close()
      close()
    }
    return client
  }
  installPlatformHost(host)
  mountApp(root)
}

async function permission() {
  if (!(await native('permission')))
    throw Object.assign(new Error('连接电脑需要局域网权限，请在设置中允许访问附近的设备。'), {
      code: 'permission'
    })
}

function address(text) {
  const url = new URL(text.includes('://') ? text : 'https://' + text)
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !url.port
  )
    throw new Error('请输入电脑地址和端口，例如 192.168.1.10:18421。')
  return url.origin
}

/** @param {object} props 本机已配对电脑和启动状态。 @returns {import('react').ReactElement} */
export function Welcome({ initial, dismiss }) {
  const [status, setStatus] = useState('')
  const [problem, setProblem] = useState(() => (initial.error ? new Error(initial.error) : null))
  const [value, setValue] = useState('')
  const [panel, setPanel] = useState('')
  const [digits, setDigits] = useState('')
  const [requestName, setRequestName] = useState('')
  const [selected, select] = useState(null)
  const [machines, setMachines] = useState(() =>
    initial.computers.map((pc) => ({
      ...named(pc),
      current: !!initial.owner && machineKey(pc) === machineKey(initial.owner)
    }))
  )
  const [nickname, rename] = useState('')
  const [reuse, offer] = useState(null)
  const [waiting, setWaiting] = useState(false)
  const attempt = useRef(0)
  const busy = !!status
  const welcome = useRef(null)
  useEffect(() => {
    if (busy || problem) welcome.current?.scrollTo({ top: 0 })
  }, [busy, problem])
  const stopped = useRef(false)

  const switching = !!initial.owner
  const [adding, setAdding] = useState(false)
  const menu = switching && !adding && !selected && !reuse
  const owner = initial.owner
  const currentMachine = machines.find((pc) => pc.current)
  function back() {
    if (selected) choose(null)
    else {
      setAdding(false)
      setPanel('')
      setValue('')
      setProblem(null)
    }
  }
  const run = useCallback(
    async (task, label = '正在连接电脑…') => {
      const current = ++attempt.current
      setProblem(null)
      setStatus(label)
      try {
        let result = await task(current)
        while (result?.pending && attempt.current === current) {
          setWaiting(true)
          setDigits(result.digits || '')
          setStatus(result.digits ? '请核对两边的数字，在电脑上允许连接。' : '请在电脑上允许连接。')
          await wait(1000)
          if (attempt.current !== current) return
          result = await native('poll')
        }
        if (result?.deviceId && attempt.current === current) {
          setWaiting(false)
          setDigits('')
          setStatus('正在打开舞台…')
          if (result.reuse) {
            offer(result)
            return
          }
          if (
            initial.owner?.reconnect &&
            !initial.owner.retained &&
            machineKey(result) === machineKey(initial.owner)
          ) {
            await initial.owner.reconnect()
            dismiss()
            return
          }
          if (switching) {
            leaving = true
            window.Sakiko.postMessage(JSON.stringify({ op: 'handoff' }))
          } else await mount(result)
        }
      } catch (error) {
        if (attempt.current === current) {
          if (error.code === 'unauthorized' && !switching) {
            disconnect(Error('连接授权已失效，本机离线内容仍可查看。'))
            return
          }
          setProblem(error)
        }
      } finally {
        if (attempt.current === current) {
          setRequestName('')
          setDigits('')
          setWaiting(false)
          setStatus('')
        }
      }
    },
    [initial, dismiss, switching]
  )

  useEffect(() => {
    if (switching || initial.error || !initial.permitted) return
    // 只恢复启动时已授权的连接，拒绝权限后不自动弹窗。
    const timer = setTimeout(() => {
      if (initial.pending) void run(() => native('poll'))
      else if (initial.active) void run(() => native('connect', { serverId: initial.active }))
    }, 0)
    return () => clearTimeout(timer)
  }, [initial, run, switching])

  useEffect(() => {
    if (stopped.current || problem?.code !== 'offline' || !initial.active || panel || selected)
      return
    function recover() {
      if (!stopped.current && !document.hidden && !busy)
        void run(() => native('connect', { serverId: initial.active }))
    }
    const timer = setTimeout(recover, 8000)
    document.addEventListener('visibilitychange', recover)
    window.addEventListener('android-network', recover)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', recover)
      window.removeEventListener('android-network', recover)
    }
  }, [problem, initial, panel, selected, run, busy])

  async function pair(text) {
    if (!text) throw new Error('未读到二维码，请选择其他图片或粘贴配对链接。')
    let invite
    try {
      invite = parseDeviceLink(text.trim(), 'native')
    } catch {
      throw new Error('无法识别该链接，请使用电脑「连接设备」中的二维码或完整配对链接。')
    }
    if (invite.kind !== 'native') throw new Error('请在电脑上开启「手机客户端」，再扫描新二维码。')
    if (expired(invite)) throw new Error('配对邀请已过期，请重新扫码。')
    setStatus('正在验证电脑身份…')
    await permission()
    setValue('')
    return native('pair', invite)
  }

  function scan(method) {
    stopped.current = true
    return run(async () => {
      const text = await native(method)
      if (text === '' && method === 'scan')
        throw Object.assign(new Error('无法使用相机，请检查相机权限，或选择其他连接方式。'), {
          code: 'permission'
        })
      if (text != null) return pair(text)
    }, '正在读取二维码…')
  }
  function connect(pc, origin = '') {
    stopped.current = true
    return run(async () => {
      await permission()
      try {
        return await native('connect', { serverId: pc.serverId, origin })
      } catch (error) {
        if (error.code !== 'unauthorized') throw error
        setMachines((items) =>
          items.map((item) =>
            machineKey(item) === machineKey(pc) ? { ...item, retained: true } : item
          )
        )
        select(null)
        setPanel('')
        throw new Error(
          '这台电脑已取消当前设备的连接权限，本机内容已保留，如需继续同步请重新连接。'
        )
      }
    })
  }
  function request(item) {
    stopped.current = true
    setRequestName(item.name)
    setWaiting(true)
    return run(async (current) => {
      await permission()
      const end = Date.now() + 120000
      // 等待时仅查询页面是否已经打开，不重复提交申请。获准进入核对阶段后只轮询同一个设备身份。
      while (current === attempt.current && Date.now() < end) {
        if (!document.hidden) {
          const reply = await native('requestNearby', { origin: item.origin, pin: item.pin })
          if (!reply.waiting) return reply
        }
        await wait(2000)
      }
      if (current === attempt.current) throw new Error('等待超时，请重新连接。')
    }, '请在电脑上打开「设置 → 连接设备」，连接申请会自动出现。')
  }
  async function cancel() {
    ++attempt.current
    setDigits('')
    setRequestName('')
    setWaiting(false)
    setStatus('正在取消…')
    try {
      await native('cancel')
    } catch (error) {
      setProblem(error)
    } finally {
      setStatus('')
    }
  }
  const [keep, setKeep] = useState(true)
  function saveNickname() {
    const next = nickname.trim()
    if (next) localStorage.setItem(machineKey(selected), next)
    else localStorage.removeItem(machineKey(selected))
    if (selected.current)
      window.dispatchEvent(new CustomEvent('android-nickname', { detail: next || selected.name }))
    setMachines(machines.map(named))
    select(named(selected))
    setPanel('')
  }
  function forget() {
    return run(async () => {
      if (!selected.retained) await native('forget', { serverId: selected.serverId })
      if (!keep || selected.retained) {
        const id = selected.serverId + '.' + selected.fingerprint
        await native('stageDelete', selected)
        for (const storage of [localStorage, sessionStorage])
          for (const key of Object.keys(storage))
            if (key.startsWith('dsakiko.' + id + '.')) storage.removeItem(key)
        await new Promise((resolve, reject) => {
          const req = indexedDB.deleteDatabase('dsakiko-models.' + id)
          req.onsuccess = resolve
          req.onerror = req.onblocked = () => reject(Error('清理未完成，请重启后重试。'))
        })
      }
      setMachines(
        machines.flatMap((item) =>
          machineKey(item) !== machineKey(selected)
            ? [item]
            : keep && !item.retained
              ? [{ ...item, retained: true }]
              : []
        )
      )
      select(null)
      setPanel('')
    }, '正在移除配对…')
  }
  function choose(pc) {
    setKeep(true)
    select(pc)
    rename(pc?.nickname ?? '')
    setPanel('')
    setValue('')
    setProblem(null)
  }
  useMobileBack(
    !dismiss && (waiting || (!busy && Boolean(panel || selected))),
    () => {
      if (waiting) return void cancel()
      if (panel) {
        setPanel('')
        setValue('')
        setProblem(null)
      } else choose(null)
    },
    null
  )
  function submit(event) {
    event.preventDefault()
    if (selected) {
      try {
        void connect(selected, address(value.trim()))
      } catch {
        setProblem(new Error('请输入 IP 和端口，例如 192.168.1.10:18421。'))
      }
    } else void run(() => pair(value))
  }
  return (
    <main ref={welcome} className="android-welcome">
      <section>
        {dismiss ? (
          <div className="pc-menu-title">
            {menu ? (
              <h2>电脑连接</h2>
            ) : (
              <button className="pc-back" disabled={busy} onClick={back}>
                <ArrowLeft />
                电脑连接
              </button>
            )}
            <button
              type="button"
              className="pc-close"
              aria-label="返回舞台"
              disabled={busy}
              onClick={dismiss}
            >
              <X />
            </button>
          </div>
        ) : (
          <header>
            <img width="56" src={logo} alt="" />
            <img width="146" src={wordmark} alt="数字小祥" />
          </header>
        )}

        {busy && (
          <div className="android-pair android-status" role="status">
            {requestName && (
              <h2>
                正在连接 <bdi>{requestName}</bdi>
              </h2>
            )}
            {digits && (
              <strong className="pc-digits">
                {digits.slice(0, 3)} {digits.slice(3)}
              </strong>
            )}
            <p>{status}</p>
            {waiting && <button onClick={cancel}>取消等待</button>}
          </div>
        )}
        {problem && (
          <div className="android-pair" role="alert">
            <p>{problem.message}</p>
            <AndroidUpdates webviewVersion={webviewVersion} />
            {problem.code === 'permission' && (
              <button onClick={() => native('settings')}>打开系统设置</button>
            )}
          </div>
        )}
        {reuse && (
          <div className="android-pair">
            <h2>找到这台电脑的本机记录</h2>
            <p>已重新连接这台电脑，将继续使用你之前保存的离线内容和草稿。</p>
            <button
              className="android-primary"
              disabled={busy}
              onClick={() => run(() => native('connect', { serverId: reuse.serverId }))}
            >
              复用并连接
            </button>
            <button disabled={busy} onClick={() => (dismiss ? dismiss() : disconnect())}>
              先返回管理本机数据
            </button>
          </div>
        )}
        {menu && !busy && (
          <div className="android-pair">
            <div className="pc-row">
              <button onClick={() => choose(currentMachine)}>
                <Laptop />
                {currentMachine ? (
                  <ComputerName pc={currentMachine} machines={machines} />
                ) : (
                  <bdi>{owner.name}</bdi>
                )}
                <small>{owner.offline ? '离线' : '已连接'}</small>
              </button>
              <button aria-label="管理电脑" onClick={() => choose(currentMachine)}>
                管理
              </button>
            </div>
            {owner.problem && <p>{owner.problem}</p>}
            {owner.offline && !owner.retained && (
              <button
                onClick={() => {
                  void owner.reconnect().then(dismiss).catch(setProblem)
                }}
              >
                重新连接
              </button>
            )}
            {machines.some((pc) => !pc.current) && <h3>其他电脑</h3>}
            {machines
              .filter((pc) => !pc.current)
              .map((pc) => (
                <div className="pc-row" key={machineKey(pc)}>
                  <button onClick={() => (pc.retained ? choose(pc) : connect(pc))}>
                    <ComputerName pc={pc} machines={machines} />
                  </button>
                  <button onClick={() => choose(pc)}>管理</button>
                </div>
              ))}
            <button onClick={() => setAdding(true)}>添加电脑</button>
            <button className="pc-exit" onClick={() => disconnect()}>
              <Unplug />
              {owner.offline ? '返回配对页' : '断开连接'}
            </button>
          </div>
        )}
        {!reuse && !menu && !selected && (
          <Computers
            machines={switching ? [] : machines}
            permitted={initial.permitted}
            busy={busy}
            selected={selected}
            choose={choose}
            request={request}
            connect={connect}
            allow={permission}
          />
        )}
        {!busy && !reuse && !menu && (
          <div className="android-pair">
            {selected ? (
              <>
                {!switching && (
                  <button className="pc-back" onClick={() => choose(null)}>
                    <ArrowLeft />
                    返回
                  </button>
                )}
                <div className="pc-summary">
                  <h2>
                    <bdi>{selected.nickname || selected.name}</bdi>
                  </h2>
                  <button
                    aria-label="修改本机备注"
                    aria-expanded={panel === 'rename'}
                    onClick={() => setPanel(panel === 'rename' ? '' : 'rename')}
                  >
                    <Pencil />
                  </button>
                  <span>
                    {selected.retained
                      ? '仅离线'
                      : selected.revoked
                        ? '需重新授权'
                        : selected.current
                          ? owner.offline
                            ? '离线'
                            : '已连接'
                          : '已配对'}
                  </span>
                </div>
                {panel === 'rename' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      saveNickname()
                    }}
                  >
                    <input
                      aria-label="电脑备注"
                      maxLength={32}
                      placeholder={selected.name}
                      value={nickname}
                      onChange={(e) => rename(e.target.value)}
                    />
                    <button type="submit">保存</button>
                  </form>
                )}
                <dl className="pc-info">
                  <dt>IP</dt>
                  <dd>{new URL(selected.origin).hostname}</dd>
                  {!!selected.lastConnectedAt && (
                    <>
                      <dt>上次连接</dt>
                      <dd>{connectionTime(selected.lastConnectedAt)}</dd>
                    </>
                  )}
                </dl>
                <button
                  className="pc-expand"
                  aria-expanded={panel === 'storage'}
                  onClick={() => setPanel(panel === 'storage' ? '' : 'storage')}
                >
                  本机存储 {panel === 'storage' ? <ComputerUsage pc={selected} /> : <ChevronDown />}
                </button>
                <button
                  className="pc-expand"
                  aria-expanded={panel === 'details' || panel === 'link'}
                  onClick={() => setPanel(panel === 'details' || panel === 'link' ? '' : 'details')}
                >
                  连接详情 <ChevronDown />
                </button>
                {(panel === 'details' || panel === 'link') && (
                  <div className="pc-details">
                    <dl className="pc-info">
                      <dt>地址</dt>
                      <dd>{new URL(selected.origin).host}</dd>
                      {selected.addresses
                        ?.filter((url) => url !== selected.origin)
                        .map((url) => (
                          <div className="pc-address" key={url}>
                            <dt>备用地址</dt>
                            <dd>{new URL(url).host}</dd>
                          </div>
                        ))}
                      <dt>指纹</dt>
                      <dd>{selected.fingerprint}</dd>
                    </dl>
                    {selected.current &&
                      localStorage.getItem('dsakiko.ui.android.developer') === 'true' && (
                        <ConnectionDetails />
                      )}
                    {!selected.retained && (
                      <button
                        className="pc-link"
                        aria-expanded={panel === 'link'}
                        onClick={() => setPanel(panel === 'link' ? 'details' : 'link')}
                      >
                        输入地址
                      </button>
                    )}
                    {panel === 'link' && (
                      <ConnectionForm
                        selected={selected}
                        submit={submit}
                        value={value}
                        setValue={setValue}
                      />
                    )}
                  </div>
                )}
                {!selected.current && (
                  <button
                    onClick={() => {
                      if (!dismiss) return run(() => offline(selected), '正在读取本机数据…')
                      sessionStorage.setItem(
                        'android-offline',
                        JSON.stringify([selected.serverId, selected.fingerprint])
                      )
                      disconnect()
                    }}
                  >
                    查看本机记录
                  </button>
                )}
                {!selected.retained && !selected.current && (
                  <button className="android-primary" onClick={() => connect(selected)}>
                    <Laptop />
                    重新连接
                  </button>
                )}
              </>
            ) : (
              <>
                {!switching && <p>请扫描电脑端的二维码。</p>}
                <button className="android-primary" onClick={() => scan('scan')}>
                  <QrCode />
                  扫码连接
                </button>
              </>
            )}
            {!selected && (
              <button
                className="pc-link"
                aria-expanded={panel === 'link'}
                onClick={() => setPanel(panel === 'link' ? '' : 'link')}
              >
                其他连接方式
              </button>
            )}
            {!selected && panel === 'link' && (
              <>
                <ConnectionForm submit={submit} value={value} setValue={setValue} />
                <button onClick={() => scan('photo')}>从相册选择二维码</button>
                {!dismiss && !problem && (
                  <details>
                    <summary>应用更新</summary>
                    <AndroidUpdates webviewVersion={webviewVersion} />
                  </details>
                )}
              </>
            )}
            {selected && (
              <button
                className="pc-forget"
                aria-expanded={panel === 'forget'}
                onClick={() => setPanel(panel === 'forget' ? '' : 'forget')}
              >
                <Unplug />
                {selected.retained ? '删除本机数据' : '移除本机配对'}
              </button>
            )}
            {selected?.current && panel === 'forget' && (
              <p>
                请先{owner.offline ? '返回配对页' : '断开连接'}，再到电脑管理中
                {selected.retained ? '删除本机数据' : '移除配对'}。
              </p>
            )}
            {selected && !selected.current && panel === 'forget' && (
              <>
                {!selected.retained && !selected.current && (
                  <label>
                    <input
                      type="checkbox"
                      checked={keep}
                      onChange={(e) => setKeep(e.target.checked)}
                    />
                    保留离线资源、记录和草稿
                  </label>
                )}
                <p>
                  {selected.retained || !keep
                    ? '将永久删除这台电脑在本机的记录、草稿和下载。电脑上的原件不受影响。'
                    : '移除后需重新配对才能连接，本机离线内容会保留，下次重连这台电脑时可继续使用。'}
                </p>
                {!selected.retained && !selected.current && (
                  <p>电脑可能仍保留授权记录，可在电脑的「连接设备」中撤销。</p>
                )}
                <button onClick={forget}>确认移除</button>
              </>
            )}
          </div>
        )}
      </section>
    </main>
  )
}
function RouteStatus({ route }) {
  if (!route) return null
  const duration = Math.max(0, Math.floor(route.duration / 1000))
  return (
    <div className="route-status">
      <p>
        {route.network} · {route.connected ? '已连接' : '未连接'} {duration} 秒
      </p>
      {route.rows.map((item) => (
        <p key={item.address}>
          <strong>{item.address}</strong>
          <br />
          {item.priority} · {item.state}
          {item.delay > 0 && ' · ' + Math.ceil(item.delay / 1000) + ' 秒后重试'}
        </p>
      ))}
      <p>局域网发现 · {route.discovery}</p>
    </div>
  )
}

/** @param {number} time 最近一次登录成功的时间戳。 @returns {string} 手机本地时间。 */
function connectionTime(time) {
  const date = new Date(time)
  const day =
    date.toDateString() === new Date().toDateString() ? '今天' : date.toLocaleDateString('zh-CN')
  return (
    day +
    ' ' +
    date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  )
}

/** @param {object} props 仅在用户展开本机存储时统计，切换电脑后丢弃旧结果。 @returns {import('react').ReactElement} */
function ComputerUsage({ pc }) {
  const [size, setSize] = useState('正在计算…')
  useEffect(() => {
    let active = true
    native('stageUsage', pc)
      .then((bytes) => {
        if (active) setSize(formatBytes(bytes))
      })
      .catch(() => {
        if (active) setSize('暂时无法读取')
      })
    return () => {
      active = false
    }
  }, [pc])
  return <span role="status">{size}</span>
}

/** @param {object} props 已配对电脑使用手动地址，新电脑使用配对链接。 @returns {import('react').ReactElement} */
function ConnectionForm({ selected, submit, value, setValue }) {
  return (
    <form onSubmit={submit}>
      <input
        type={selected ? 'text' : 'password'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck="false"
        aria-label={selected ? '电脑地址' : '配对链接'}
        placeholder={selected ? 'IP:端口' : '粘贴完整配对链接'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" disabled={!value.trim()}>
        连接
      </button>
    </form>
  )
}

function ConnectionDetails() {
  const [expanded, setExpanded] = useState(false)
  const [route, setRoute] = useState(null)
  const [samples, setSamples] = useState([])
  useEffect(() => {
    if (!expanded) return
    let active = true
    let timer
    async function refresh() {
      if (!document.hidden && window.dsVisible !== false) {
        const value = await native('routeStatus').catch(() => null)
        if (active) setRoute(Array.isArray(value?.rows) ? value : null)
      }
      if (active) timer = setTimeout(refresh, 1000)
    }
    void refresh()
    void native('traceRead')
      .then((rows) => {
        if (active) setSamples([...connectionSamples(), ...(Array.isArray(rows) ? rows : [])])
      })
      .catch(() => {})
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [expanded])
  return (
    <details className="connection-details" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>连接诊断</summary>
      <RouteStatus route={route} />
      {!samples.length && !route && <p>本次运行暂无记录</p>}
      {samples.map(({ phase, status, ms }, i) => (
        <p key={i}>
          {phase} · {status} · {ms} ms
        </p>
      ))}
    </details>
  )
}
native('init').then(async (initial) => {
  installPredictiveBack((enabled) => native('backState', { enabled }))
  if (localStorage.getItem('dsakiko.ui.android.developer') === 'true')
    void native('traceMode', { enabled: true }).catch(() => {})
  webviewVersion = initial.version
  updateWindow(initial)
  watchPalette()
  const error = sessionStorage.getItem('android-error')
  sessionStorage.removeItem('android-error')
  const requested = sessionStorage.getItem('android-offline')
  sessionStorage.removeItem('android-offline')
  if (initial.connected && !error && !requested) return mount(initial.connected)
  const last = initial.computers.find((pc) =>
    requested
      ? JSON.stringify([pc.serverId, pc.fingerprint]) === requested
      : !pc.retained && pc.serverId === initial.active
  )
  try {
    if (last && !error && !initial.pending && (await offline(last, !requested))) return
  } catch (problem) {
    root.render(<Welcome initial={{ ...initial, error: problem.message }} />)
    return
  }
  root.render(<Welcome initial={{ ...initial, error }} />)
})
