package org.dsakiko.android

import android.content.Context
import android.os.SystemClock
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

private fun nowMs() = SystemClock.elapsedRealtime()
private fun offline() = Problem("offline", "暂时找不到电脑。")

// 一个调度器属于一个 Activity。探测并行，登录在发起恢复的工作线程串行执行。
// 网络回调只作废当前批次，不等探测、认证或局域网搜索完成。
internal class RouteScheduler(context: Context) {
    private val journal = ConnectionJournal(File(context.noBackupFilesDir, "network"))
    private val probes = Executors.newFixedThreadPool(2)
    private val scanner = Executors.newSingleThreadExecutor()
    private val discovery = Discovery(context)
    private val gate = Any()
    @Volatile private var view = NetworkView()
    @Volatile private var current: Batch? = null
    @Volatile private var enabled = true
    private var serial = 0L
    private var since = 0L
    private var lastScan = -30000L
    private var connectedAt = 0L
    private var owner = ""
    private var slots = linkedMapOf<String, AddressSlot>()
    private var selected: AddressSlot? = null
    @Volatile private var lastGateway: Gateway? = null
    private var closed = false
    private var warmGeneration = 0L
    fun warmToken() = synchronized(gate) { ++warmGeneration }

    private class Result(val origin: String = "", val peer: Gateway? = null,
                         val error: Problem? = null, val elapsed: Long = 0)

    private inner class Batch(val server: String, val net: NetworkView, val number: Long) {
        val results = LinkedBlockingQueue<Result>()
        val pending = mutableMapOf<String, Gateway>()
        var search: Future<*>? = null
        var explicit = false
        var warming = false
        var started = nowMs()
        fun stop(keep: Gateway? = null) {
            search?.cancel(true)
            pending.values.filter { it !== keep }.forEach { it.close() }
            pending.clear()
            results.offer(Result())
        }
        fun checkActive() {
            if (current !== this || !enabled || closed) throw offline()
        }
    }

    private fun cancel() {
        warmGeneration++
        val old = current
        current = null
        old?.stop()
        if (old != null) journal.log("#${old.number} cancel")
    }
    fun invalidate() = synchronized(gate) { cancel() }
    fun disconnected(peer: Gateway?) = synchronized(gate) {
        if (lastGateway === peer && connectedAt > 0L) interrupt()
    }
    fun forgetActive() = synchronized(gate) {
        reset()
        lastGateway = null
        since = 0
        connectedAt = 0
    }
    fun reset() = synchronized(gate) {
        cancel()
        slots.clear()
        selected = null
        lastScan = -30000L
    }
    fun environment(next: NetworkView) = synchronized(gate) {
        if (next != view) {
            view = next
            reset()
            journal.log("network ${next.kind} available=${next.online}")
        }
    }
    fun foreground(visible: Boolean) = synchronized(gate) {
        if (enabled != visible) {
            enabled = visible
            reset()
        }
    }

    private fun candidate(origin: String, history: JSONObject?, net: NetworkView): AddressSlot {
        val ip = InetAddress.getByName(checkedOrigin(origin).toHttpUrl().host)
        val direct = net.sameLan(ip)
        val hint = history?.optJSONObject(origin)?.let {
            RouteHint(it.optString("type"), it.optLong("time"), it.optLong("ms"))
        }
        val seen = hint != null && hint.environment == net.kind && net.kind != "未知"
        val priority = priorityOf(ip, direct, net.routes.any { it.contains(ip) }, seen)
        return AddressSlot(origin, direct, priority, hint)
    }

    private fun begin(data: JSONObject, addresses: List<String>, explicit: Boolean): Batch {
        val id = data.getString("serverId")
        if (closed || !enabled || !view.online) throw offline()
        if (!explicit && current?.explicit == true) throw Problem("busy", "正在切换电脑。")
        if (owner != id || explicit) {
            reset()
            owner = id
            since = 0
        }
        if (current?.warming == true && current?.server == id && nowMs() - current!!.started < 6000) {
            return current!!.also { it.warming = false }
        }
        cancel()
        slots.keys.retainAll(addresses.toSet())
        for (address in addresses)
            slots.getOrPut(address) { candidate(address, data.optJSONObject("history"), view) }
        return Batch(id, view, ++serial).also { it.explicit = explicit; current = it }
    }

    private fun Batch.probe(data: JSONObject, slot: AddressSlot) {
        val peer = Gateway(slot.origin, server, data.getString("fingerprint"), data.getString("alias"), slot.direct)
        pending[slot.origin] = peer
        slot.status = if (warming) "预探测" else "探测中"
        journal.log("#$number candidate=${peer.attempt} probe ${slot.priority}")
        probes.execute {
            val start = nowMs()
            val failure = try {
                if (current !== this) return@execute
                peer.probeAddress()
                null
            } catch (e: Exception) { connectionFailure(e) }
            results.offer(Result(slot.origin, peer, failure, nowMs() - start))
        }
    }

    // 原通道心跳正常就撤销预探测。失效时恢复任务直接接收在途或已完成的探测。
    fun warm(token: Long, data: JSONObject, addresses: List<String>, active: Gateway) = synchronized(gate) {
        if (token != warmGeneration || !enabled || closed || !view.online || current != null || active !== lastGateway) return@synchronized
        val batch = begin(data, addresses, false)
        val slot = nextSlot(slots.values.filter { it.origin != active.origin && it.priority != Priority.LAST },
            emptySet(), nowMs())
        if (slot == null) cancel() else {
            batch.warming = true
            batch.probe(data, slot)
        }
    }
    fun healthy() = synchronized(gate) {
        warmGeneration++
        if (current?.warming == true) cancel()
    }

    private fun Batch.scan() {
        lastScan = nowMs()
        journal.log("#$number discovery")
        search = scanner.submit {
            try {
                discovery.search { origin, _ -> results.offer(Result(origin)) }
            } finally { results.offer(Result()) }
        }
    }

    private fun failed(slot: AddressSlot, error: Problem) {
        val time = nowMs()
        slot.failed(time, time - since, error)
        journal.log("failure ${error.code} ${slot.priority} delay=${maxOf(0L,slot.due-time)}")
    }

    fun connected(peer: Gateway) = synchronized(gate) {
        if (lastGateway !== peer) {
            owner = peer.server
            slots.clear()
            selected = null
        }
        lastGateway = peer
        connectedAt = nowMs()
        if (since != 0L) journal.log("online ms=${connectedAt-since}", false)
        since = 0
        slots.values.forEach { it.reset() }
        selected?.status = "已连接"
    }

    private fun interrupt() {
        if (since == 0L) {
            since = nowMs()
            journal.log("recovering", false)
        }
        // 认证后若取票或 WebSocket 开通失败，同样计入该地址的退避。
        if (connectedAt == 0L) selected?.let { failed(it, offline()) }
        selected = null
        connectedAt = 0
    }

    fun connect(data: JSONObject, addresses: List<String>, automatic: Boolean, manual: Boolean,
                commit: (Gateway, RouteHint) -> JSONObject, revoked: () -> Unit): JSONObject {
        val batch = synchronized(gate) {
            begin(data, addresses, !automatic).also { interrupt() }
        }
        try {
            return batch.run(data, automatic, manual, commit, revoked)
        } catch (e: Problem) {
            if (e.code != "offline") journal.log("stopped ${e.code.takeIf { it in terminalCodes } ?: "other"}", false)
            throw e
        } finally {
            synchronized(gate) { if (current === batch) cancel() }
        }
    }

    private fun Batch.run(data: JSONObject, automatic: Boolean, manual: Boolean,
                          commit: (Gateway, RouteHint) -> JSONObject, revoked: () -> Unit): JSONObject {
        val known = synchronized(gate) { slots.keys.toSet() }
        val tried = mutableSetOf<String>()
        var scanDone = manual || !net.local
        var initial = true
        val stagger = !automatic || lastGateway == null
        val scanAt = started + if (synchronized(gate) { slots.values.any { it.direct } }) 300 else 0
        while (true) {
            val wait = synchronized(gate) {
                checkActive()
                val now = nowMs()
                if (automatic && net.local && !manual && scanDone && now - lastScan >= 30000) scanDone = false
                if (search == null && !scanDone && now >= scanAt) {
                    if (now - lastScan >= 30000) scan() else scanDone = true
                }
                val blocked = if (automatic) pending.keys else pending.keys + tried
                val delaySecond = initial && stagger && now < started + 250
                while (pending.size < (if (delaySecond) 1 else 2)) {
                    val slot = nextSlot(slots.values, pending.keys + blocked, now) ?: break
                    probe(data, slot)
                }
                if (pending.isEmpty() && scanDone) {
                    val security = slots.values.firstOrNull { it.origin in known && it.terminal != null }
                    if (security != null && known.all { it in tried }) throw security.terminal!!
                    if (!automatic || slots.values.none { it.terminal == null }) throw offline()
                }
                val due = slots.values.filter { it.terminal == null && it.due > now }.minOfOrNull { it.due }
                val deadlines = listOfNotNull(if (delaySecond) started + 250 else null,
                    if (!scanDone && search == null) scanAt else null,
                    if (automatic && pending.size < 2) due else null,
                    if (automatic && net.local && scanDone) lastScan + 30000 else null)
                (deadlines.minOrNull()?.minus(now) ?: 30000L).coerceIn(1, 30000)
            }
            val result = results.poll(wait, TimeUnit.MILLISECONDS) ?: continue
            val peer = result.peer
            if (peer == null) {
                synchronized(gate) {
                    checkActive()
                    if (result.origin.isEmpty()) {
                        search = null
                        scanDone = true
                    } else if (slots.size < known.size + 5 && result.origin !in slots) {
                        runCatching { candidate(result.origin, null, net) }.getOrNull()?.let { slots[result.origin] = it }
                    }
                }
                continue
            }
            initial = false
            tried.add(result.origin)
            val slot = synchronized(gate) {
                checkActive()
                journal.log("#$number candidate=${peer.attempt} ${result.error?.code ?: "ready"} ms=${result.elapsed}")
                slots.getValue(result.origin).also { it.status = "认证中" }
            }
            var failure = result.error
            if (failure == null) {
                val start = nowMs()
                try {
                    peer.login(data.getString("deviceId"))
                } catch (error: IOException) {
                    failure = connectionFailure(error)
                } catch (problem: Problem) {
                    synchronized(gate) {
                        checkActive()
                        if (problem.code == "unauthorized") revoked()
                    }
                    throw problem
                }
                ConnectionMetrics.record(peer.attempt, "认证", failure?.code ?: "ok", start)
                if (failure == null) synchronized(gate) {
                    checkActive()
                    val hint = RouteHint(net.kind, System.currentTimeMillis(), result.elapsed)
                    val response = commit(peer, hint)
                    current = null
                    stop(peer)
                    selected = slot
                    slot.status = "等待订阅"
                    lastGateway = peer
                    journal.log("#$number candidate=${peer.attempt} authenticated ms=${nowMs()-start}")
                    return response
                }
            }
            synchronized(gate) {
                checkActive()
                pending.remove(slot.origin)
                failed(slot, failure)
                peer.close()
            }
        }
    }

    fun snapshot(): JSONObject = synchronized(gate) {
        val rows = JSONArray()
        val active = lastGateway?.origin?.takeIf { connectedAt > 0L }
        if (active != null && active !in slots) rows.put(obj("address" to active.substringAfter("://"),
            "priority" to "当前", "state" to "已连接", "delay" to 0))
        for (slot in slots.values) {
            val state = when {
                slot.origin == active -> "已连接"
                slot.due > nowMs() -> "等待重试"
                current == null && slot != selected -> "待命"
                else -> slot.status
            }
            rows.put(obj("address" to slot.origin.substringAfter("://"), "priority" to slot.priority.label,
                "state" to state, "delay" to maxOf(0L, slot.due - nowMs())))
        }
        obj("network" to if (view.online) view.kind else "无网络", "rows" to rows,
            "duration" to (nowMs() - (if (connectedAt > 0L) connectedAt else since.takeIf { it > 0L } ?: nowMs())),
            "connected" to (connectedAt > 0L),
            "discovery" to when {
                !enabled || !view.online || !view.local -> "暂停"
                current?.search != null -> "搜索中"
                else -> "待命"
            })
    }

    fun close() = synchronized(gate) {
        closed = true
        cancel()
        probes.shutdownNow()
        scanner.shutdownNow()
        journal.close()
    }

    private companion object {
        val terminalCodes = setOf("identity", "certificate_time", "tls", "unauthorized", "update_desktop", "update_client")
    }
}
