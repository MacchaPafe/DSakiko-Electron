import { NativeNetwork, NativeSwitch } from './NativeNetwork.jsx'
import { SwitchRow } from './SwitchSetting.jsx'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, Pencil, MonitorSmartphone, RefreshCw } from 'lucide-react'
import { Input } from '../../components/ui/fields.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { QRCodeSVG } from 'qrcode.react'
import { Button } from '../../components/ui/button.jsx'
import { platformHost } from '../../host/platform.js'

import './device-settings.css'

function addressOption({ address, label, name, selectable }) {
  return {
    value: address,
    label: [address, name, label, selectable ? '' : '不支持'].filter(Boolean).join(' · '),
    disabled: !selectable
  }
}

function AddressChoice({ state, busy, change }) {
  const { addresses, network } = state
  const { address: value, single } = network
  function onChange(address) {
    if (address !== value) change('configure', { address })
  }
  const options = addresses.map(addressOption)
  return (
    <div className="device-address">
      <div className="device-address-header">
        <h4>连接地址</h4>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => change('refresh')}
          aria-label="刷新连接地址"
          title="刷新连接地址"
        >
          <RefreshCw />
        </Button>
      </div>
      {options.length >= 4 ? (
        <SelectField
          label="连接地址"
          options={options}
          value={value}
          onChange={onChange}
          disabled={busy}
          customPopover
        />
      ) : (
        <div className="device-address-rows" role="group" aria-label="连接地址">
          {options.map((item) =>
            options.length === 1 && item.value === value ? (
              <strong key={item.value}>{item.label}</strong>
            ) : (
              <Button
                key={item.value}
                variant="ghost"
                size="sm"
                aria-pressed={item.value === value}
                disabled={busy || item.disabled}
                onClick={() => onChange(item.value)}
              >
                {item.value === value && <Check />}
                {item.label}
              </Button>
            )
          )}
        </div>
      )}
      {network.running && single && options.length > 1 && <p>切换地址会断开已有网页连接。</p>}
    </div>
  )
}

// 每次检查连接申请都会返回新对象，二维码只在实际链接变化时重新编码。
const AccessImage = memo(function AccessImage({ link }) {
  return <QRCodeSVG title="连接二维码" value={link} marginSize={4} size={184} />
})

function Countdown({ expiresAt }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const digits = (value) => String(value).padStart(2, '0')
  return (
    <span className="device-countdown">
      {digits(Math.floor(seconds / 60))}:{digits(seconds % 60)} 后刷新
    </span>
  )
}

function ApprovalCard({ code, busy, change }) {
  const { pending } = code
  return (
    <div className="settings-card device-approval">
      <MonitorSmartphone aria-hidden="true" size={32} />
      <h4 role="status">
        <bdi>{pending.name}</bdi> 请求连接
      </h4>
      {code.digits ? (
        <>
          <strong className="device-digits">
            {code.digits.slice(0, 3)} {code.digits.slice(3)}
          </strong>
          <p>请核对手机上的数字。只有两边一致时才允许连接。</p>
        </>
      ) : (
        <p>{pending.kind === 'native' ? '手机客户端' : '浏览器 WebUI'} · 请仅允许你刚发起的连接</p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => change('cancel', code.id)}
        >
          拒绝
        </Button>
        <Button size="sm" disabled={busy} onClick={() => change('approve', pending.deviceId)}>
          允许连接
        </Button>
      </div>
      <Countdown expiresAt={code.expiresAt} />
    </div>
  )
}

function AccessCard({ state, busy, change }) {
  const { network, code } = state
  const { link } = code
  const local = network.address === '127.0.0.1'
  const [details, setDetails] = useState(false)
  const [feedback, setFeedback] = useState(() =>
    state.approved ? { link, status: 'approved' } : null
  )
  const status = feedback?.link === link ? feedback.status : null
  const input = useRef(null)
  const help = useRef(null)
  const back = useRef(null)
  const focusAfterFlip = useRef(null)

  useLayoutEffect(() => {
    const target = focusAfterFlip.current
    if (!target) return
    focusAfterFlip.current = null
    target.focus({ preventScroll: true })
  }, [details])
  useEffect(() => {
    if (status !== 'copied' && status !== 'approved') return
    const timer = setTimeout(() => setFeedback(null), 2200)
    return () => clearTimeout(timer)
  }, [feedback, status])

  function flip(showDetails) {
    focusAfterFlip.current = showDetails ? back.current : help.current
    setDetails(showDetails)
    setFeedback(null)
  }

  async function copy() {
    try {
      await platformHost().clipboard.writeText(link)
      setFeedback({ link, status: 'copied' })
    } catch {
      if (input.current?.value !== link) return
      if (details) input.current.select()
      setFeedback({ link, status: 'failed' })
    }
  }

  const copyLabel =
    status === 'copied' ? (
      <>
        <Check />
        已复制
      </>
    ) : (
      '复制链接'
    )
  const native = Boolean(network.endpoint)
  const label = native ? '配对链接' : '访问链接'
  const helpLabel = local && !native ? '更改连接地址' : '遇到问题？'
  let instruction = local ? '此链接仅限这台电脑使用' : ''
  if (!local) {
    instruction = native ? '使用手机客户端扫码连接' : '使用浏览器扫码连接'
    if (code.shared) instruction = '使用手机客户端或浏览器扫码连接'
  }
  if (status === 'approved') instruction = '已允许连接，二维码已刷新'
  return (
    <div className="device-access" data-details={details}>
      <div className="settings-card device-scan" inert={details} aria-hidden={details}>
        <div className="device-qr">
          <AccessImage link={link} />
        </div>
        <Countdown key={code.id} expiresAt={code.expiresAt} />
        {status === 'failed' && !details ? (
          <p role="alert">复制失败，请重试或点击「{helpLabel}」手动复制。</p>
        ) : (
          <h4 aria-live="polite">{instruction}</h4>
        )}
        <div className="device-actions">
          <Button size="sm" variant="link" onClick={copy} disabled={busy} aria-live="polite">
            {copyLabel}
          </Button>
          <span aria-hidden="true">·</span>
          <Button ref={help} size="sm" variant="link" onClick={() => flip(true)}>
            {helpLabel}
          </Button>
        </div>
      </div>
      <div className="settings-card device-access-details" inert={!details} aria-hidden={!details}>
        <Button ref={back} size="sm" variant="link" onClick={() => flip(false)}>
          <ArrowLeft />
          返回扫码
        </Button>
        <p>
          {local
            ? '要用手机扫码，请先选择电脑的局域网地址。'
            : '请确认手机和电脑连接了同一个 Wi-Fi。如果仍然无法连接，可以试试其他地址。'}
        </p>
        {native ? (
          <p>可在「高级设置」中更换网络，或将配对链接粘贴到手机客户端。</p>
        ) : (
          <AddressChoice state={state} busy={busy} change={change} />
        )}
        <div className="device-access-link">
          <h4>{label}</h4>
          <div className="device-link">
            <Input
              ref={input}
              aria-label={label}
              value={link}
              readOnly
              spellCheck={false}
              onFocus={(event) => event.target.select()}
              onClick={(event) => event.target.select()}
            />
            <Button size="sm" onClick={copy} disabled={busy} aria-live="polite">
              {copyLabel}
            </Button>
          </div>
          {details && status === 'failed' && (
            <p role="alert">自动复制失败，已选中链接，请手动复制。</p>
          )}
        </div>
      </div>
    </div>
  )
}

function ConnectionPanel({ state, busy, change }) {
  const [preferred, setPreferred] = useState('native')
  const phone = state.native
  const web = state.code
  const native = phone.code
  const pending = [state.nearby, web, native].find((item) => item?.pending)
  if (pending) return <ApprovalCard key={pending.id} code={pending} busy={busy} change={change} />
  const separate = web && native && !web.shared
  const usePhone = !web || (separate && preferred === 'native')
  const current = usePhone ? phone : state
  if (!current.code) return null
  return (
    <div className="settings-stack">
      {separate && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="选择二维码">
          <p className="mr-auto">手机客户端与浏览器使用不同二维码，请按需切换。</p>
          <Button
            size="sm"
            variant={usePhone ? 'default' : 'outline'}
            aria-pressed={usePhone}
            onClick={() => setPreferred('native')}
          >
            手机客户端
          </Button>
          <Button
            size="sm"
            variant={!usePhone ? 'default' : 'outline'}
            aria-pressed={!usePhone}
            onClick={() => setPreferred('web')}
          >
            浏览器
          </Button>
        </div>
      )}
      <AccessCard
        key={current.network.webOrigin ?? current.network.endpoint}
        state={current}
        busy={busy}
        change={change}
      />
    </div>
  )
}

function NetworkSettings({ state, busy, configure, change, onAndroidDownload }) {
  const { network } = state
  const [confirm, setConfirm] = useState(false)
  function toggle(enabled) {
    if (enabled && !network.confirmed) setConfirm(true)
    else configure({ enabled })
  }
  function accept() {
    setConfirm(false)
    configure({ enabled: true, confirmed: true })
  }
  const { enabled, error, webPort } = network
  let failure = '暂时无法使用这个地址，请检查网络或换一个地址。'
  if (error === 'port_conflict') failure = '端口 ' + webPort + ' 正在使用中。'
  if (error === 'address_unavailable')
    failure = '原地址 ' + network.address + ' 已不可用，请选择当前地址。'
  return (
    <div className="settings-card device-switches">
      <NativeSwitch
        state={state.native}
        busy={busy}
        change={change}
        onDownload={onAndroidDownload}
      />
      <div>
        <SwitchRow
          title="浏览器 WebUI"
          checked={enabled}
          disabled={busy || confirm}
          onCheckedChange={toggle}
          hint="使用浏览器连接并使用数字小祥。请仅在可信的私人网络中开启。"
        />
        {confirm && (
          <div className="device-notice">
            <h4>请只在可信的私人网络中开启</h4>
            <p>
              网络中的其他人可能读取或篡改对话、密钥和登录信息。你允许连接的设备还可以修改模型配置并使用工具。
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirm(false)}>
                取消
              </Button>
              <Button size="sm" onClick={accept}>
                了解风险并开启
              </Button>
            </div>
          </div>
        )}
        {error && (
          <div className="device-notice">
            <p role="alert">{failure}浏览器 WebUI 尚未开启。</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => configure({})}>
                重试
              </Button>
              {error === 'port_conflict' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => configure({ alternative: true })}
                >
                  使用其他端口
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function AdvancedSettings({ state, busy, change }) {
  const { single, address } = state.network
  let hint = '可以通过电脑连接的任何网络访问数字小祥。'
  if (single)
    hint =
      address === '127.0.0.1'
        ? '127.0.0.1 只能在这台电脑上使用。'
        : '其他设备只能通过 ' + address + ' 连接数字小祥。'
  return (
    <details className="device-advanced">
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        高级设置
      </summary>
      <div className="settings-stack">
        <NativeNetwork
          state={state.native}
          busy={busy || Boolean(state.native.code?.pending)}
          change={change}
        />
        <div className="settings-card settings-stack">
          <h4>浏览器 WebUI</h4>
          <SwitchRow
            title="只允许通过所选地址连接"
            checked={single}
            disabled={busy || Boolean(state.code?.pending)}
            onCheckedChange={(value) => change('configure', { single: value })}
            hint={hint}
          />
          {!state.network.enabled && <AddressChoice state={state} busy={busy} change={change} />}
        </div>
      </div>
    </details>
  )
}

function DeviceName({ device, busy, change }) {
  const [editing, setEditing] = useState(false)
  const cancelled = useRef(false)
  const pencil = useRef(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!editing && !busy && restoreFocus.current) {
      restoreFocus.current = false
      pencil.current?.focus({ preventScroll: true })
    }
  }, [editing, busy])

  function edit() {
    cancelled.current = false
    setEditing(true)
  }

  function finish(event) {
    const name = event.currentTarget.value.trim()
    setEditing(false)
    if (!cancelled.current && name && name !== device.name)
      change('rename', { deviceId: device.deviceId, name })
  }

  function handleKey(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancelled.current = event.key === 'Escape'
    restoreFocus.current = true
    event.currentTarget.blur()
  }

  if (editing)
    return (
      <Input
        autoFocus
        data-keep-window
        aria-label="设备名称"
        defaultValue={device.name}
        maxLength={64}
        onFocus={(event) => event.target.select()}
        onKeyDown={handleKey}
        onBlur={finish}
      />
    )
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h4 className="break-all">
        <bdi>{device.name}</bdi>
      </h4>
      <Button
        ref={pencil}
        size="icon-xs"
        variant="ghost"
        className="text-muted-foreground"
        onClick={edit}
        disabled={busy}
        aria-label="修改设备名称"
        title="修改设备名称"
      >
        <Pencil />
      </Button>
    </div>
  )
}

// 连接码只在用户查看这里时按需生成。离开设置不会让刚复制的链接立即失效。
async function readDevices(manage, action, id) {
  let next = await manage(action, id)
  // 地址在查看期间消失时，重新检查监听状态并直接显示可选地址。
  if (action === 'list' && next.network?.running && !next.network.webOrigin)
    next = await manage('refresh')
  const phoneApproved =
    action === 'approve' && next.devices.some((d) => d.deviceId === id && d.kind === 'native')
  try {
    if (next.network?.webOrigin && !next.invitation && !next.native.invitation?.pending)
      next = await manage('invite', next.network.address)
    if (next.native?.network.endpoint && !next.native.invitation && !next.invitation?.pending)
      next = await manage('inviteNative')
  } catch (error) {
    if (action === 'approve') return { ...next, inviteFailed: true }
    throw error
  }
  return {
    ...next,
    code: next.invitation,
    approved: action === 'approve' && (!phoneApproved || next.invitation?.shared),
    native: next.native && { ...next.native, code: next.native.invitation, approved: phoneApproved }
  }
}

/** @param {object} props 下载入口。 @returns {import('react').ReactElement} 只有桌面主窗口可以允许设备连接。 */
export function DeviceSettings({ onAndroidDownload }) {
  const manage = platformHost().localAdministration.devices
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(null)
  const network = state?.network
  const configure = (patch) => change('configure', patch)
  const sequence = useRef(0)
  const section = useRef(null)
  const lifecycle = platformHost().lifecycle
  const [visible, setVisible] = useState(() => lifecycle.getState().visible)
  useLayoutEffect(() => lifecycle.subscribe((state) => setVisible(state.visible)), [lifecycle])
  const discoverable = state?.native?.network.enabled && state.native.network.discovery
  // 只有此页面在最前面时续期。隐藏或退出立即收回，进程意外退出由后端短租期兜底。
  useLayoutEffect(() => {
    if (!visible || !discoverable || !section.current) return
    const element = section.current
    let watching = false
    function publish(active) {
      if (!active && !watching) return
      watching = active
      void manage(active ? 'watchNearby' : 'leaveNearby').catch(() => {})
    }
    function update() {
      publish(!element.closest('[hidden],[inert]'))
    }
    const observer = new MutationObserver(update)
    for (let parent = element; parent; parent = parent.parentElement)
      observer.observe(parent, { attributeFilter: ['hidden', 'inert'] })
    const heartbeat = setInterval(update, 1500)
    update()
    return () => {
      observer.disconnect()
      clearInterval(heartbeat)
      publish(false)
    }
  }, [manage, discoverable, visible])
  useEffect(() => {
    if (!visible || busy || error || (state && !state.code && !state.native?.network.enabled))
      return
    let disposed = false
    const version = sequence.current
    async function refresh() {
      try {
        const next = await readDevices(manage, state ? 'list' : 'refresh')
        if (!disposed && version === sequence.current) setState(next)
      } catch {
        if (!disposed && version === sequence.current) setError('暂时无法读取连接状态，请重试。')
      }
    }
    const expiry = Math.min(
      state?.code?.expiresAt ?? Infinity,
      state?.native?.code?.expiresAt ?? Infinity
    )
    const remaining = state ? Math.max(0, expiry - Date.now()) : 0
    const timer = setTimeout(refresh, Math.min(remaining, 800))
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [state, busy, error, manage, visible])

  async function change(action, id) {
    const version = ++sequence.current
    setBusy(true)
    setError('')
    try {
      const next = await readDevices(manage, action, id)
      // 附近申请有独立的确认数字，不会轮换正在显示的二维码。
      if (action === 'approve' && state?.nearby?.pending.deviceId === id) {
        next.approved = false
        next.native.approved = false
      }
      if (version === sequence.current) {
        setState(next)
        if (next.inviteFailed) setError('已允许连接，但未能生成新二维码。请刷新后重试。')
        setRemoving(null)
      }
    } catch {
      setError('操作未完成，请刷新后重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={section} className="device-sections">
      {network && (
        <NetworkSettings
          state={state}
          busy={busy}
          configure={configure}
          change={change}
          onAndroidDownload={onAndroidDownload}
        />
      )}
      {state?.legacy && (
        <section className="settings-card settings-stack">
          <h3>升级设备连接</h3>
          <p>升级后，之前的设备需要重新连接。原来的连接记录和聊天记录都会保留。</p>
          <Button disabled={busy} onClick={() => change('upgrade')}>
            升级设备连接
          </Button>
        </section>
      )}
      {network && <ConnectionPanel state={state} change={change} busy={busy} />}
      {network?.enabled && !network.webOrigin && (
        <div className="settings-card">
          <AddressChoice state={state} busy={busy} change={change} />
        </div>
      )}
      {network && <AdvancedSettings state={state} busy={busy} change={change} />}
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert">{error}</p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => change('refresh')}>
            刷新
          </Button>
        </div>
      )}
      {state?.devices.length > 0 && (
        <section className="settings-stack">
          <h3>已允许连接的设备</h3>
          {state.devices.map((device) => (
            <div className="settings-card" key={device.deviceId}>
              <div className="settings-card-title">
                <div className="min-w-0 flex-1">
                  <DeviceName device={device} busy={busy} change={change} />
                  <small>
                    {device.kind === 'native' ? '手机客户端' : '浏览器'} · 首次连接于{' '}
                    {new Date(device.createdAt).toLocaleString()}
                  </small>
                </div>
                {removing !== device.deviceId && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRemoving(device.deviceId)}
                  >
                    撤销
                  </Button>
                )}
              </div>
              {removing === device.deviceId && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="mr-auto">
                    撤销后，该设备将无法继续连接。已下载的内容仍保留在设备上。
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRemoving(null)}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => change('revoke', device.deviceId)}
                  >
                    确认撤销
                  </Button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
