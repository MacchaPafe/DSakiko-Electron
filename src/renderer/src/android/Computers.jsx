import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, Laptop, RefreshCw, Smartphone } from 'lucide-react'
import { native } from './bridge.js'

/** @param {object} props 同名电脑在列表里用上次成功连接的主机地址区分。 @returns {import('react').ReactElement} */
export function ComputerName({ pc, machines, label = pc.name }) {
  const name = pc.nickname || label
  const duplicate = machines.some((item) => item !== pc && (item.nickname || item.name) === name)
  return (
    <bdi>
      {name}
      {duplicate && <span>{new URL(pc.origin).hostname}</span>}
    </bdi>
  )
}

/** @param {object} props 欢迎页当前可见的电脑与连接操作。 @returns {import('react').ReactElement} */
export function Computers({
  machines,
  permitted,
  busy,
  selected,
  choose,
  connect,
  request,
  allow
}) {
  const [devices, setDevices] = useState([])
  const [searching, setSearching] = useState(false)
  const [enabled, setEnabled] = useState(permitted)
  const [failure, setFailure] = useState('')
  const running = useRef(false)
  const search = useCallback(async () => {
    if (running.current || document.hidden) return
    running.current = true
    setFailure('')
    setSearching(true)
    setDevices([])
    const search = String(performance.now())
    const seen = new Map()
    function accept({ detail }) {
      if (detail.search !== search || seen.has(detail.found.pin)) return
      seen.set(detail.found.pin, detail.found)
      setDevices([...seen.values()])
    }
    window.addEventListener('android-found', accept)
    try {
      await native('nearby', { search })
      setDevices([...seen.values()])
    } catch (error) {
      setFailure(error.message)
      if (error.code === 'permission') setEnabled(false)
    } finally {
      window.removeEventListener('android-found', accept)
      setSearching(false)
      running.current = false
    }
  }, [])
  async function grant() {
    try {
      await allow()
      setEnabled(true)
    } catch (error) {
      setFailure(error.message)
    }
  }
  useEffect(() => {
    if (busy || selected) return
    if (!enabled) {
      function resume() {
        if (!document.hidden)
          void native('permitted')
            .then(setEnabled)
            .catch(() => {})
      }
      document.addEventListener('visibilitychange', resume)
      return () => document.removeEventListener('visibilitychange', resume)
    }
    const timer = setTimeout(search, 250)
    document.addEventListener('visibilitychange', search)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', search)
    }
  }, [enabled, busy, selected, search])
  const others = devices.filter((item) => !item.known)
  function saved(pc) {
    const seen = devices.find((item) => item.known === pc.serverId)
    const label =
      pc.name === pc.origin.split('://')[1]
        ? seen?.name || '电脑 ' + (machines.indexOf(pc) + 1)
        : pc.name
    let status = searching ? '查找中' : '暂未找到'
    if (!enabled) status = '点按连接'
    if (seen) status = '在线'
    if (pc.retained) status = '仅离线'
    else if (pc.revoked) status = '重新授权'
    if (pc.current) status = '✓ 当前'
    return (
      <div key={pc.serverId + pc.fingerprint} className="pc-row">
        <button
          disabled={busy}
          onClick={() =>
            pc.retained || pc.current
              ? choose(pc)
              : pc.revoked && seen
                ? request(seen)
                : connect(pc, seen?.origin)
          }
        >
          <Laptop />
          <ComputerName pc={pc} label={label} machines={machines} />
          <small data-online={!!seen && !pc.revoked && !pc.retained}>{status}</small>
        </button>
        <button
          disabled={busy}
          aria-label="管理电脑"
          onClick={() => choose({ ...pc, name: label })}
        >
          <ChevronRight />
        </button>
      </div>
    )
  }
  let hint = '暂未发现其他电脑'
  if (searching) hint = '正在寻找附近的电脑…'
  if (!enabled) hint = '允许访问局域网，查找身边的电脑'
  return (
    <div hidden={!!selected} className="android-list">
      {machines.length > 0 && (
        <section className="android-computers">
          <h2>我的电脑</h2>
          {machines.map(saved)}
        </section>
      )}
      <section className="android-computers android-nearby">
        <div className="pc-title">
          <h2>附近的电脑</h2>
          {enabled && (
            <button aria-label="重新搜索" disabled={busy || searching} onClick={search}>
              <RefreshCw size={17} />
            </button>
          )}
        </div>
        <div className="pc-search" aria-hidden={others.length > 0} inert={others.length > 0}>
          <div className="pc-empty">
            <div className="pc-radar" data-searching={searching && !others.length}>
              <Smartphone />
            </div>
            <p role="status">{failure || hint}</p>
            {!enabled && (
              <button disabled={busy} onClick={failure ? () => native('settings') : grant}>
                {failure ? '打开系统设置' : '允许访问'}
              </button>
            )}
          </div>
        </div>
        {others.map((item) => (
          <div className="pc-row" key={item.pin}>
            <button disabled={busy} onClick={() => request(item)}>
              <Laptop />
              <bdi>{item.name}</bdi>
              <span>连接</span>
            </button>
          </div>
        ))}
      </section>
    </div>
  )
}
