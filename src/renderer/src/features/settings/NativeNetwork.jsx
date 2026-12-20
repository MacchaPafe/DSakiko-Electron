import { QrCode, RefreshCw } from 'lucide-react'
import { SwitchRow } from './SwitchSetting.jsx'
import { Button } from '../../components/ui/button.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'

function AdapterOptions({ items, current, label, choose, disabled }) {
  const options = items.map(({ name, address, label }) => ({
    value: name,
    label: [name, address, label].filter(Boolean).join(' · '),
    disabled: !address
  }))
  if (items.length >= 4)
    return (
      <SelectField
        label={label}
        value={current}
        options={options}
        onChange={choose}
        placeholder={label}
        disabled={disabled}
        customPopover
      />
    )
  return (
    <div className="device-address-rows" role="group" aria-label={label}>
      {options.map((item) => (
        <Button
          key={item.value}
          variant="ghost"
          size="sm"
          aria-pressed={item.value === current}
          disabled={disabled || item.disabled}
          onClick={() => choose(item.value)}
        >
          {item.label}
        </Button>
      ))}
    </div>
  )
}

function adapterStatus(item, port) {
  if (!item.address || item.error === 'address_unavailable') return '等待网络，恢复后自动连接'
  if (item.error === 'port_conflict') return '端口 ' + port + ' 正在使用中'
  if (item.error) return '启动失败，请重试或更换网络'
  if (!item.name) return '仅限本机使用'
  if (item.discovery === 'failed') return '自动发现不可用，仍可扫码或粘贴链接'
  if (item.discovery === 'published') return '已开启局域网发现'
  if (item.discovery === 'starting') return '正在启动局域网发现'
  return '可扫码或通过链接连接'
}

/** @param {object} props 手机入口开关，失败时可直接重试。 @returns {import('react').ReactElement} */
export function NativeSwitch({ state, change, busy, onDownload }) {
  const { enabled, all, running, tlsPort } = state.network
  const failed = state.addresses.filter(
    (item) => item.error && item.error !== 'address_unavailable'
  )
  const conflict = failed.some((item) => item.error === 'port_conflict')
  const configure = (patch) => change('configureNative', patch)
  const waiting = enabled && !running && !failed.length
  const hint = (
    <>
      使用数字小祥手机客户端连接这台电脑。
      <Button variant="link" size="xs" className="device-download-link" onClick={onDownload}>
        <QrCode />
        下载客户端
      </Button>
      {all && (
        <span className="block">{enabled ? '当前' : '开启后'}允许所有网络，包含公共网络。</span>
      )}
      {waiting && <span className="block">正在等待网络，恢复后将自动开启。</span>}
    </>
  )
  return (
    <section aria-label="手机客户端连接">
      <SwitchRow
        title="手机客户端"
        checked={enabled}
        disabled={busy}
        hint={hint}
        onCheckedChange={(enabled) => configure({ enabled })}
      />
      {enabled && failed.length > 0 && (
        <div className="device-notice">
          <p role="alert">
            {conflict ? '端口 ' + tlsPort + ' 正在使用中。' : '部分网络连接未能启动。'}
            请在高级设置中查看详情。
          </p>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => configure({})}>
              重试
            </Button>
            {conflict && (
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
    </section>
  )
}

/** @param {object} props 原生入口的网卡选择和实际监听状态。 @returns {import('react').ReactElement} */
export function NativeNetwork({ state, change, busy }) {
  const { network, addresses } = state
  const { enabled, interfaces, tlsPort, all, discovery } = network
  const selected = all
    ? addresses.filter((item) => item.name)
    : interfaces.map((name) => addresses.find((item) => item.name === name))
  const available = addresses.filter((item) => item.name && !interfaces.includes(item.name))
  const configure = (patch) => change('configureNative', patch)
  function limit(checked) {
    if (!checked) return configure({ all: true })
    const first = addresses.find((item) => item.available) ?? addresses[0]
    configure({ interfaces: [first.name] })
  }
  function choose(name) {
    if (name === interfaces[0]) return
    const rest = interfaces.slice(1).filter((entry) => entry !== name)
    configure({ interfaces: name ? [name, ...rest] : [''] })
  }
  function remove(name) {
    configure({ interfaces: interfaces.filter((entry) => entry !== name) })
  }
  return (
    <div className="settings-card settings-stack device-adapters">
      <h4>手机客户端</h4>
      <SwitchRow
        title="只允许通过所选网络连接"
        checked={!all}
        disabled={busy}
        hint="防止在公共网络等其他网络中被连接。移除网络会断开当前连接。"
        onCheckedChange={limit}
      />
      <SwitchRow
        title="局域网自动发现"
        checked={discovery}
        disabled={busy}
        hint="让同一 Wi-Fi 下的手机自动找到这台电脑。"
        onCheckedChange={(value) => configure({ discovery: value })}
      />
      {!all && (
        <div className="device-address">
          <div className="device-address-header">
            <h4>首选网卡</h4>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label="刷新网卡"
              onClick={() => change('refresh')}
            >
              <RefreshCw />
            </Button>
          </div>
          <AdapterOptions
            label="连接网卡"
            current={interfaces[0]}
            items={addresses}
            choose={choose}
            disabled={busy}
          />
          {interfaces[0] && available.length > 0 && (
            <>
              <h4>同时允许其他网络</h4>
              <AdapterOptions
                label="添加网卡"
                items={available}
                current=""
                disabled={busy}
                choose={(name) => configure({ interfaces: [...interfaces, name] })}
              />
            </>
          )}
          <p>选择「仅本机」后仅限这台电脑本机测试使用。</p>
        </div>
      )}
      {(enabled || interfaces.length > 1) && selected.length > 0 && (
        <div className="device-bindings">
          {selected.map((item) => (
            <div key={item.name} className="device-binding">
              <div>
                <h4>
                  {item.name || '本机'}
                  {item.address && ' · ' + item.address + ' · ' + tlsPort}
                </h4>
                {enabled && <p>{adapterStatus(item, tlsPort)}</p>}
              </div>
              {!all && interfaces.length > 1 && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove(item.name)}>
                  移除
                </Button>
              )}
            </div>
          ))}
          {selected.some((item) => item.discovery === 'failed') && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => configure({})}>
              重试自动发现
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
