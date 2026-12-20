package org.dsakiko.android

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import javax.net.ssl.SSLException

// 只有完成登录且身份匹配的地址才会进入此列表。兼容只记录 origin 的本机配对。
internal fun recentAddresses(origin: String, previous: List<String>) =
    (listOf(origin) + previous).filter { it.isNotBlank() }.distinct().take(3)

private fun JSONObject.savedAddresses(): List<String> {
    val extra = optJSONArray("addresses") ?: JSONArray()
    return recentAddresses(getString("origin"), List(extra.length()) { extra.optString(it) })
}

internal class Connections(context: Context) {
    private val prefs = context.getSharedPreferences("computers", Context.MODE_PRIVATE)
    val discovery = Discovery(context)
    @Volatile var gateway: Gateway? = null
        private set
    @Volatile var deviceId = ""
        private set
    @Volatile private var pending: Gateway? = null
    @Volatile private var closed = false

    fun list(): JSONObject {
        val machines = JSONArray()
        for ((key, data) in prefs.all) if (key.startsWith("pc:")) {
            machines.put(JSONObject(data.toString()).apply { remove("alias") })
        } else if (key.startsWith("kept:")) {
            machines.put(JSONObject(data.toString()).put("retained", true))
        }
        return obj("computers" to machines, "active" to prefs.getString("active", ""))
    }

    @Synchronized fun resume(server: String, fingerprint: String): JSONObject {
        val current = gateway
        if (current != null && (server != current.server || fingerprint != current.fingerprint))
            throw Problem("changed", "已切换电脑。")
        if (record(server)?.optString("fingerprint") != fingerprint || pending != null)
            throw Problem("changed", "配对信息已变化。")
        return connect(server)
    }

    private fun record(server: String) = prefs.getString("pc:$server", null)?.let(::JSONObject)

    private fun retained(server: String, pin: String) = "kept:$server:$pin"
    fun known(server: String, pin: String) = record(server)?.getString("fingerprint") == pin ||
        prefs.contains(retained(server, pin))
    fun discard(server: String, pin: String) { prefs.edit().remove(retained(server, pin)).commit() }

    private fun activate(peer: Gateway, id: String, fallbackName: String): JSONObject {
        check(!closed)
        val name = peer.computer.ifBlank { fallbackName }
        val saved = obj("serverId" to peer.server, "fingerprint" to peer.fingerprint,
            "origin" to peer.origin, "alias" to peer.alias, "deviceId" to id, "name" to name)
        val old = record(peer.server)
        val previous = old?.takeIf { it.optString("fingerprint") == peer.fingerprint }
        saved.put("addresses", JSONArray(recentAddresses(peer.origin, previous?.savedAddresses().orEmpty())))
        val reuse = prefs.contains(retained(peer.server, peer.fingerprint))
        val obsolete = pendingRecord()?.optString("alias")
        check(prefs.edit().putString("pc:${peer.server}", saved.toString())
            .putString("active", if (reuse) gateway?.server ?: "" else peer.server).remove("pending").remove(retained(peer.server, peer.fingerprint)).commit())
        if (old != null && old.getString("alias") != peer.alias)
            runCatching { Identity.remove(old.getString("alias")) }
        if (!obsolete.isNullOrEmpty() && obsolete != peer.alias) runCatching { Identity.remove(obsolete) }
        if (pending !== peer) pending?.close()
        if (reuse) {
            peer.close()
            pending = null
            return saved.apply { remove("alias"); put("reuse", true) }
        }
        gateway?.close()
        deviceId = id
        gateway = peer
        pending = null
        return obj("serverId" to peer.server, "deviceId" to id, "protocol" to peer.protocol,
            "fingerprint" to peer.fingerprint, "reuse" to reuse, "name" to name)
    }

    // 把待批准身份写在本机，丢失回包或进程重启可用同一密钥继续。邀请本身不落盘。
    @Synchronized fun pair(input: JSONObject): JSONObject {
        val server = UUID.fromString(input.getString("serverId")).toString()
        val fingerprint = input.getString("fingerprint")
        val origin = checkedOrigin(input.getString("endpoint"))
        val invitation = input.getString("invitation")
        val token = Regex("[A-Za-z0-9_-]{43}")
        require(token.matches(fingerprint) && token.matches(invitation))
        val known = record(server)
        if (known != null && known.getString("fingerprint") != fingerprint)
            throw Problem("identity", "这台电脑的安全信息已变化，请确认是同一台电脑后，移除原配对再重新连接。")
        if (known != null) {
            try { return connect(server, origin) }
            catch (problem: Problem) { if (problem.code != "unauthorized") throw problem }
        }
        val expires = input.getLong("expiresAt")
        if (expires <= System.currentTimeMillis()) throw Problem("expired", "邀请已过期，请重新扫码。")
        val previous = pendingRecord()
        val reuse = previous != null && previous.optString("fingerprint") == fingerprint &&
            previous.optString("serverId") == server && previous.optLong("invited") == expires
        if (!reuse) cancel()
        val alias = if (reuse) previous!!.getString("alias") else Identity.create()
        val name = Build.MODEL.trim().ifEmpty { "Android" }.take(60)
        val draft = obj("alias" to alias, "serverId" to server, "fingerprint" to fingerprint,
            "origin" to origin, "invited" to expires, "expiresAt" to expires)
        check(prefs.edit().putString("pending", draft.toString()).commit())
        val peer = Gateway(origin, server, fingerprint, alias)
        pending?.close()
        pending = peer
        val result = peer.pair(invitation, name)
        draft.put("deviceId", result.getString("deviceId")).put("expiresAt", result.getLong("expiresAt"))
        check(prefs.edit().putString("pending", draft.toString()).commit())
        return obj("pending" to true, "name" to name)
    }

    private fun pendingRecord() = prefs.getString("pending", null)?.let(::JSONObject)

    // 扫描结果只在本轮欢迎页短暂有效；不能把页面传来的任意地址或设备名称当作身份。
    private val candidates = java.util.concurrent.ConcurrentHashMap<String, String>()

    fun discover(found: (JSONObject) -> Unit) {
        val end = android.os.SystemClock.elapsedRealtime() + 6500
        candidates.clear()
        val records = prefs.all.filterKeys { it.startsWith("pc:") }.values.map { JSONObject(it.toString()) }
        discovery.search { origin, label ->
            if (!closed && android.os.SystemClock.elapsedRealtime() < end) {
                val pin = runCatching { candidatePin(origin) }.getOrNull()
                if (pin != null) {
                    candidates[origin] = pin
                    val known = records.find { it.optString("fingerprint") == pin }
                    found(obj("origin" to origin, "name" to label, "pin" to pin,
                        "known" to known?.getString("serverId")))
                }
            }
        }
    }

    @Synchronized fun requestNearby(input: JSONObject): JSONObject {
        val origin = checkedOrigin(input.getString("origin"))
        val pin = candidates[origin]
        if (pin == null || pin != input.getString("pin"))
            throw Problem("expired", "电脑地址已变化，请重新搜索。")
        val hello = Gateway(origin, "", pin, "")
        val info = try {
            hello.nearby("hello")
        } catch (problem: Problem) {
            if (problem.code == "unauthorized")
                throw Problem("update_desktop", "这台电脑暂不支持附近连接，请扫码连接。")
            throw problem
        } catch (error: IOException) {
            if (error is SSLException) throw error
            return obj("waiting" to true)
        } finally { hello.close() }
        if (!info.optBoolean("ready")) return obj("waiting" to true)
        val server = UUID.fromString(info.getString("serverId")).toString()
        val known = record(server)
        if (known != null) {
            if (known.getString("fingerprint") != pin)
                throw Problem("identity", "这台电脑的身份已改变，请先核实原来的连接。")
            // 只有用户点了重新申请且旧身份已撤销时才重新建立授权。
            try { return connect(server, origin) }
            catch (problem: Problem) { if (problem.code != "unauthorized") throw problem }
        }
        cancel()
        val alias = Identity.create()
        val peer = Gateway(origin, server, pin, alias)
        try {
            val result = peer.requestNearby(Build.MODEL.trim().ifBlank { "Android" }.take(60))
            if (result.optBoolean("waiting")) return result
            val draft = result.put("serverId", server).put("origin", origin).put("alias", alias)
                .put("fingerprint", pin).put("expiresAt", System.currentTimeMillis() + 120000)
            check(prefs.edit().putString("pending", draft.toString()).commit())
            pending = peer
            return obj("pending" to true, "digits" to result.getString("digits"))
        } finally {
            if (pending !== peer) {
                peer.close()
                Identity.remove(alias)
            }
        }
    }

    @Synchronized fun cancel() {
        val draft = pendingRecord()
        if (draft != null && draft.has("requestId")) runCatching {
            val peer = pending ?: savedGateway(draft, draft.getString("origin"))
            try { peer.nearby("cancel", obj("id" to draft.getString("requestId"))) }
            finally { peer.close() }
        }
        pending?.close()
        pending = null
        pendingRecord()?.let { Identity.remove(it.getString("alias")) }
        prefs.edit().remove("pending").apply()
    }

    @Synchronized fun poll(): JSONObject {
        val draft = pendingRecord() ?: throw Problem("empty", "请重新扫码。")
        if (draft.getLong("expiresAt") <= System.currentTimeMillis()) {
            cancel()
            throw Problem("expired", "连接申请已过期。")
        }
        val peer = pending ?: savedGateway(draft, draft.getString("origin")).also { pending = it }
        val device = draft.getString("deviceId")
        try {
            peer.login(device)
        } catch (problem: Problem) {
            if (problem.code == "pairing_pending") return obj("pending" to true, "name" to Build.MODEL,
                "digits" to draft.optString("digits"))
            if (problem.code == "unauthorized") {
                cancel()
                throw Problem("rejected", "本次连接已结束。如需连接，请重新申请。")
            }
            throw problem
        }
        return activate(peer, device, peer.origin.substringAfter("://"))
    }

    fun resumePending() = pendingRecord()?.has("deviceId") == true

    private fun savedGateway(data: JSONObject, address: String) = Gateway(address, data.getString("serverId"),
        data.getString("fingerprint"), data.getString("alias"))

    @Synchronized fun connect(server: String, override: String = ""): JSONObject {
        val data = record(server) ?: throw Problem("missing", "请先配对这台电脑。")
        val device = data.getString("deviceId")
        val first = override.ifEmpty { data.getString("origin") }
        var mismatch = false
        fun tryAddress(address: String): JSONObject? {
            val peer = savedGateway(data, address)
            try {
                peer.login(device)
                val name = data.optString("name").let { if (it == data.getString("origin").substringAfter("://")) address.substringAfter("://") else it }
                return activate(peer, device, name)
            } catch (problem: Problem) {
                // 仅已核验公钥的电脑明确拒绝已配对身份时移除登录凭据。
                if (problem.code == "unauthorized") forget(server)
                throw problem
            } catch (error: IOException) {
                if (address == first && error is SSLException) mismatch = true
                return null
            } finally { if (peer !== gateway) peer.close() }
        }
        val known = if (override.isEmpty()) data.savedAddresses() else listOf(first)
        for (address in known) tryAddress(address)?.let { return it }
        if (override.isEmpty()) {
            for (address in discovery.search().keys.filter { it !in known }.take(5)) {
                tryAddress(address)?.let { return it }
            }
        }
        if (mismatch) throw Problem("identity", "无法验证这台电脑的身份，请检查地址或重新搜索。")
        throw Problem("offline", "暂时找不到电脑。请检查局域网和手机客户端开关。")
    }

    @Synchronized fun disconnect() {
        prefs.edit().remove("active").commit()
        gateway?.close()
        gateway = null
        deviceId = ""
    }

    @Synchronized fun forget(server: String) {
        val saved = record(server) ?: return
        if (prefs.getString("active", null) == server) disconnect()
        Identity.remove(saved.getString("alias"))
        val pin = saved.getString("fingerprint")
        saved.remove("alias")
        saved.remove("deviceId")
        prefs.edit().remove("pc:$server").putString(retained(server, pin), saved.toString()).commit()
    }

    fun close() {
        closed = true
        gateway?.close()
        pending?.close()
    }
}
