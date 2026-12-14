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
      {network.running && single && options.length > 1 && <p>切换地址会断开已有设备。</p>}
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
  const { link, used } = code
  const local = network.address === '127.0.0.1'
  const [details, setDetails] = useState(false)
  const [feedback, setFeedback] = useState(null)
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
    if (status !== 'copied') return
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
  const helpLabel = local ? '更改连接地址' : '遇到问题？'
  let instruction = local ? '此链接仅限这台电脑使用' : ''
  if (used) instruction = '连接其他设备前，请点击二维码刷新'
  return (
    <div className="device-access" data-details={details}>
      <div className="settings-card device-scan" inert={details} aria-hidden={details}>
        <div className="device-qr" data-covered={Boolean(used)}>
          <AccessImage link={link} />
          {used && (
            <Button
              className="device-cover"
              variant="ghost"
              disabled={busy}
              aria-label="刷新二维码"
              onClick={() => change('invite', network.address)}
            >
              <RefreshCw />
              <strong>设备已连接</strong>
              <span>点击刷新</span>
            </Button>
          )}
        </div>
        <Countdown key={code.id} expiresAt={code.expiresAt} />
        {status === 'failed' && !details ? (
          <p role="alert">复制失败，请重试或点击「{helpLabel}」手动复制。</p>
        ) : (
          <h4>{instruction}</h4>
        )}
        <div className="device-actions">
          <Button
            size="sm"
            variant="link"
            onClick={copy}
            disabled={busy || used}
            aria-live="polite"
          >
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
        <AddressChoice state={state} busy={busy} change={change} />
        <div className="device-access-link">
          <h4>访问链接</h4>
          <div className="device-link">
            <Input
              ref={input}
              aria-label="访问链接"
              value={link}
              readOnly
              spellCheck={false}
              onFocus={(event) => event.target.select()}
              onClick={(event) => event.target.select()}
            />
            <Button size="sm" onClick={copy} disabled={busy || used} aria-live="polite">
              {copyLabel}
            </Button>
          </div>
          {details && status === 'failed' && (
            <p role="alert">自动复制失败，已选中链接，请手动复制。</p>
          )}
          {used && <p>此链接已使用。请返回扫码，点击二维码刷新。</p>}
        </div>
      </div>
    </div>
  )
}

function ConnectionPanel({ state, busy, change }) {
  const { code, network } = state
  if (!code)
    return (
      <div className="settings-card">
        <AddressChoice state={state} busy={busy} change={change} />
      </div>
    )
  if (code.pending) return <ApprovalCard code={code} busy={busy} change={change} />
  return <AccessCard key={network.webOrigin} state={state} busy={busy} change={change} />
}

function NetworkSettings({ network, busy, configure }) {
  const [confirm, setConfirm] = useState(false)
  function toggle(enabled) {
    if (enabled && !network.confirmed) setConfirm(true)
    else configure({ enabled })
  }
  function accept() {
    setConfirm(false)
    configure({ enabled: true, confirmed: true })
  }
  const { enabled, error, webPort, tlsPort } = network
  let failure = '暂时无法使用这个地址，请检查网络或换一个地址。'
  if (error === 'port_conflict') failure = '端口 ' + webPort + ' 或 ' + tlsPort + ' 正在使用中。'
  if (error === 'address_unavailable')
    failure = '原地址 ' + network.address + ' 已不可用，请选择当前地址。'
  return (
    <section className="settings-stack">
      <div className="settings-card settings-switch-card">
        <SwitchRow
          title="开启远程连接"
          checked={enabled}
          disabled={busy || confirm}
          onCheckedChange={toggle}
          hint="通过浏览器，在任何设备上使用数字小祥。"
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
            <p role="alert">{failure}远程连接尚未开启。</p>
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
    </section>
  )
}

function AdvancedSettings({ state, busy, change }) {
  const { single, address, enabled } = state.network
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
      <div className="settings-card settings-stack">
        <SwitchRow
          title="只允许通过所选地址连接"
          checked={single}
          disabled={busy || Boolean(state.code?.pending)}
          onCheckedChange={(value) => change('configure', { single: value })}
          hint={hint}
        />
        {!enabled && <AddressChoice state={state} busy={busy} change={change} />}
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
async function readDevices(manage, previous, action, id) {
  let next = await manage(action, id)
  // 地址在查看期间消失时，重新检查监听状态并直接显示可选地址。
  if (action === 'list' && next.network?.running && !next.network.webOrigin)
    next = await manage('refresh')
  const { network } = next
  if (!network?.webOrigin) return next
  const prior = previous?.code
  const sameAddress = network.webOrigin === previous?.network.webOrigin
  // 批准后后端已销毁一次性凭据。界面保留已使用的图样，用户可立即点按刷新。
  if (
    !next.invitation &&
    sameAddress &&
    prior &&
    prior.expiresAt > Date.now() &&
    (action === 'approve' || (prior.used && action !== 'configure'))
  ) {
    return { ...next, code: { ...prior, pending: null, used: true } }
  }
  if (!next.invitation) next = await manage('invite', network.address)
  const current = next.invitation
  const link = current.link ?? (prior?.id === current.id ? prior.link : network.webOrigin)
  return { ...next, code: { ...current, link } }
}

/** @returns {import('react').ReactElement} 只有桌面主窗口可以允许设备连接。 */
export function DeviceSettings() {
  const manage = platformHost().localAdministration.devices
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(null)
  const network = state?.network
  const configure = (patch) => change('configure', patch)
  const sequence = useRef(0)
  useEffect(() => {
    if (busy || error || (state && !state.code)) return
    let disposed = false
    const version = sequence.current
    async function refresh() {
      try {
        const next = await readDevices(manage, state, state ? 'list' : 'refresh')
        if (!disposed && version === sequence.current) setState(next)
      } catch {
        if (!disposed && version === sequence.current) setError('暂时无法读取连接状态，请重试。')
      }
    }
    // 等待设备申请时正常轮询。已使用的码只需等到倒计时归零，不再每秒访问后端。
    const remaining = state ? Math.max(0, state.code.expiresAt - Date.now()) : 0
    const delay = state?.code.used ? remaining : Math.min(remaining, 800)
    const timer = setTimeout(refresh, delay)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [state, busy, error, manage])

  async function change(action, id) {
    const version = ++sequence.current
    setBusy(true)
    setError('')
    try {
      const next = await readDevices(manage, state, action, id)
      if (version === sequence.current) {
        setState(next)
        setRemoving(null)
      }
    } catch {
      setError('操作未完成，请刷新后重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {network && <NetworkSettings network={network} busy={busy} configure={configure} />}
      {state?.legacy && (
        <section className="settings-card settings-stack">
          <h3>升级设备连接</h3>
          <p>升级后，之前的设备需要重新连接。原来的连接记录和聊天记录都会保留。</p>
          <Button disabled={busy} onClick={() => change('upgrade')}>
            升级设备连接
          </Button>
        </section>
      )}
      {network?.enabled && (
        <section className="settings-stack">
          <ConnectionPanel state={state} change={change} busy={busy} />
        </section>
      )}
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
                  <small>首次连接于 {new Date(device.createdAt).toLocaleString()}</small>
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
                  <p className="mr-auto">撤销后，该设备将立刻无法访问数字小祥。</p>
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
      {network && <AdvancedSettings state={state} busy={busy} change={change} />}
    </>
  )
}
