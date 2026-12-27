package org.dsakiko.android

import java.net.InetAddress
import kotlin.random.Random

internal enum class Priority(val label: String, val base: Long) {
    FIRST("优先", 250), NORMAL("普通", 500), LAST("兜底", 5000)
}

internal data class RouteHint(val environment: String, val success: Long, val latency: Long)

internal fun priorityOf(ip: InetAddress, direct: Boolean, routed: Boolean, seen: Boolean): Priority =
    when {
        direct || seen -> Priority.FIRST
        routed -> Priority.NORMAL
        ip.isSiteLocalAddress || ip.isLinkLocalAddress || (ip.address.size == 16 &&
            ip.address[0].toInt() and 0xfe == 0xfc) -> Priority.LAST
        else -> Priority.NORMAL
    }

internal fun retryDelay(priority: Priority, failures: Int, offlineMs: Long,
                        jitter: Int = Random.nextInt(90, 111)): Long {
    val limit = when {
        offlineMs < 30000 -> 4000L
        offlineMs < 120000 -> 10000L
        else -> 30000L
    }
    return minOf(limit, (priority.base shl (failures - 1).coerceIn(0, 7)) * jitter / 100)
}

internal class AddressSlot(val origin: String, val direct: Boolean, val priority: Priority,
                           val history: RouteHint?) {
    var failures = 0
    var due = 0L
    var terminal: Problem? = null
    var status = "待尝试"
    fun failed(now: Long, offlineMs: Long, reason: Problem) {
        status = reason.code
        if (reason.code != "offline") terminal = reason
        else due = now + retryDelay(priority, ++failures, offlineMs)
    }
    fun reset() {
        due = 0
        failures = 0
        terminal = null
        status = "待尝试"
    }
}

// 兜底地址在其他地址至少失败过一次后才竞争空位。冷却中的地址不占探测名额。
internal fun nextSlot(slots: Collection<AddressSlot>, busy: Set<String>, now: Long): AddressSlot? {
    val preferred = slots.any { it.priority != Priority.LAST && it.failures == 0 && it.terminal == null }
    return slots.filter { it.origin !in busy && it.terminal == null && it.due <= now &&
        (!preferred || it.priority != Priority.LAST) }
        .minWithOrNull(compareBy<AddressSlot> { it.priority }
            .thenByDescending { it.direct }
            .thenBy { it.history?.latency ?: Long.MAX_VALUE }
            .thenByDescending { it.history?.success ?: 0L })
}
