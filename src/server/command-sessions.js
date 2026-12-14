import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { problem, requireValue } from '../backend/core/support.js'

/** @typedef {{material:string, payload:string|null, expires:number}} Receipt 结果可被逐出，窗口内的执行记录仍保留。 */
/** @typedef {{origin:string|null, deviceId:string|null, expires:number, high:number, floor:number, pending:Map<number,{material:string,result:Promise<object>}>, done:Map<number,Receipt>}} Session 每个已鉴权页面独立的命令序列。 */

/** 只在一次后端运行内去重。会话号由服务端签发，失效后绝不按来访者提供的旧号码重建。 */
export class CommandSessions {
  constructor({
    now = Date.now,
    width = 1024,
    parallel = 128,
    ttl = 86400000,
    budget = 128 * 1024 * 1024,
    sessions = 1024
  } = {}) {
    Object.assign(this, { now, width, parallel, ttl, budget, sessions })
    /** @type {Map<string,Session>} */
    this.active = new Map()
    /** @type {Map<Receipt,number>} */
    this.fifo = new Map()
    this.bytes = 0
  }

  open(origin, deviceId = null) {
    this.sweep()
    requireValue(this.active.size < this.sessions, 'command_capacity', '活跃页面过多，请稍后再试。')
    const id = randomUUID()
    this.active.set(id, {
      origin,
      deviceId,
      expires: this.now() + this.ttl,
      high: 0,
      floor: 0,
      pending: new Map(),
      done: new Map()
    })
    return id
  }

  discard(entry) {
    this.bytes -= this.fifo.get(entry) ?? 0
    this.fifo.delete(entry)
    entry.payload = null
  }

  sweep(clear = false) {
    // 读取其他数据会延长页面会话，但不能无限延长某一条结果的寿命。
    for (const entry of this.fifo.keys()) {
      if (entry.expires > this.now()) break
      this.discard(entry)
    }
    for (const [id, session] of this.active) {
      if (!clear && session.expires > this.now()) continue
      for (const entry of session.done.values()) this.discard(entry)
      this.active.delete(id)
    }
  }

  revoke(deviceId) {
    for (const [id, session] of this.active) {
      if (session.deviceId !== deviceId) continue
      for (const entry of session.done.values()) this.discard(entry)
      this.active.delete(id)
    }
  }

  advance(session, floor) {
    if (floor <= session.floor) return
    session.floor = floor
    for (const [sequence, entry] of session.done) {
      if (sequence > floor) continue
      this.discard(entry)
      session.done.delete(sequence)
    }
  }

  acknowledge(origin, { commandSession, acknowledgedThrough = 0 }) {
    const session = this.active.get(commandSession)
    if (!session || session.origin !== origin || session.expires <= this.now()) return null
    requireValue(
      Number.isSafeInteger(acknowledgedThrough) &&
        acknowledgedThrough >= 0 &&
        acknowledgedThrough <= session.high
    )
    session.expires = this.now() + this.ttl
    this.advance(session, acknowledgedThrough)
    return session
  }

  finish(session, commandSession, sequence, material, payload) {
    session.pending.delete(sequence)
    const now = this.now()
    if (!this.active.has(commandSession) || sequence <= session.floor || session.expires <= now)
      return
    const entry = { material, payload: null, expires: now + this.ttl }
    session.done.set(sequence, entry)
    const size = Buffer.byteLength(payload)
    if (size > this.budget) return
    entry.payload = payload
    this.fifo.set(entry, size)
    this.bytes += size
    while (this.bytes > this.budget) this.discard(this.fifo.keys().next().value)
  }

  /** 登记和完成移交均无等待点。即使窗口越过仍在运行的命令，重试也只能等原任务。 */
  async execute(origin, command, material, run) {
    const session = this.acknowledge(origin, command)
    requireValue(session, 'command_session_expired', '命令会话已失效，请检查最新状态后再操作。')
    const { sequence, commandSession } = command
    requireValue(Number.isSafeInteger(sequence) && sequence > 0)
    const pending = session.pending.get(sequence)
    const previous = pending ?? session.done.get(sequence)
    if (previous)
      requireValue(previous.material === material, 'request_conflict', '同一命令不能修改参数。')
    let result
    if (pending) result = await pending.result
    else if (previous) {
      if (previous.expires <= this.now()) this.discard(previous)
      requireValue(
        previous.payload !== null,
        'command_result_expired',
        '命令已经执行，结果已清理，请查看最新状态。'
      )
      result = JSON.parse(previous.payload)
    } else {
      requireValue(
        sequence > session.floor,
        'command_expired',
        '命令已超出重试窗口，请查看最新状态。'
      )
      requireValue(
        session.pending.size < this.parallel,
        'command_capacity',
        '同时执行的命令过多，请稍后再试。'
      )
      session.high = Math.max(session.high, sequence)
      this.advance(session, session.high - this.width)
      const task = Promise.resolve()
        .then(run)
        .then((value) => JSON.stringify({ value: value ?? null }))
        .catch((error) => JSON.stringify({ problem: problem(error) }))
        .then((payload) => {
          this.finish(session, commandSession, sequence, material, payload)
          return JSON.parse(payload)
        })
      session.pending.set(sequence, { material, result: task })
      result = await task
    }
    return { ...result, command: { sequence, retiredThrough: session.floor } }
  }
}
