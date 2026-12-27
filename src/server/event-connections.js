import { fields, requireValue } from '../backend/core/support.js'
import { sessionTTL } from './device-authority.js'

const pagePattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const positive = (n) => Number.isSafeInteger(n) && n > 0

/** @typedef {{key:string,deviceId:string,instance:number,attempt:number}} EventOrder 由已认证设备和页面身份限定的连接顺序。 */

/** 登录凭据和端点可以变化。一次性票据只携带申请时的代数，握手成功才更新记录。 */
export class EventConnections {
  constructor(now, limit = 4096) {
    this.now = now
    this.limit = limit
    this.latest = new Map()
  }

  /** @param {object} session 登录身份。@param {object} event 票据的可选扩展。@returns {EventOrder|undefined} 老客户端和内部窗口保持独立。 */
  order(session, event) {
    if (!session || event === undefined) return
    const native = session.endpoint.startsWith('https://')
    fields(event, native ? ['instance', 'attempt'] : ['page', 'attempt'])
    requireValue(positive(event.attempt), 'invalid_event_order')
    if (native) {
      requireValue(
        session.capabilities?.includes('event-takeover') && positive(event.instance),
        'invalid_event_order'
      )
    } else {
      requireValue(
        typeof event.page === 'string' && pagePattern.test(event.page),
        'invalid_event_order'
      )
    }
    const deviceId = session.deviceId
    const order = {
      key: JSON.stringify([deviceId, native ? null : event.page]),
      deviceId,
      instance: native ? event.instance : 0,
      attempt: event.attempt
    }
    this.check(order)
    return order
  }

  check(order) {
    if (!order) return
    const last = this.latest.get(order.key)
    if (!last) {
      if (this.latest.size >= this.limit) this.sweep()
      requireValue(
        this.latest.size < this.limit,
        'subscription_capacity',
        '连接数量已达上限，请稍后重试。'
      )
      return
    }
    const newer =
      order.instance > last.instance ||
      (order.instance === last.instance && order.attempt > last.attempt)
    requireValue(newer, 'connection_replaced', '此连接已由新客户端接管。')
  }

  // 仅在同步升级回调内调用。先替换再通知旧连接，迟到的 close 不能清掉新记录。
  accept(order, replace) {
    if (!order) return
    this.check(order)
    const previous = this.latest.get(order.key)
    const current = { ...order, replace, expires: this.now() + sessionTTL }
    this.latest.set(order.key, current)
    previous?.replace?.()
    return () => {
      current.replace = null
    }
  }

  sweep() {
    const now = this.now()
    for (const [key, entry] of this.latest)
      if (!entry.replace && entry.expires <= now) this.latest.delete(key)
  }

  revoke(deviceId) {
    for (const [key, entry] of this.latest) if (entry.deviceId === deviceId) this.latest.delete(key)
  }
}
