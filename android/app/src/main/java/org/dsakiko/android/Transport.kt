package org.dsakiko.android

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.File
import java.io.OutputStream
import okhttp3.*
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

internal const val APP_ORIGIN = "https://appassets.androidplatform.net"
internal fun blocked() = WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)

// 仅传递业务命令和事件。资源走 WebView 的流式响应，模型文件不经过 JSON 消息桥。
internal class Transport(private val connections: Connections, val emit: (JSONObject) -> Unit) {
    private val sockets = ConcurrentHashMap<String, WebSocket>()
    private val opening = ConcurrentHashMap<String, WebSocket>()
    private val tickets = ConcurrentHashMap.newKeySet<Call>()
    private val timer = android.os.Handler(android.os.Looper.getMainLooper())

    // 仅取消过时的取票和未完成的握手。健康的事件连接由原通道探测决定去留。
    fun cancelOpening() {
        tickets.forEach { it.cancel() }
        opening.forEach { (id, socket) -> if (opening.remove(id, socket)) socket.cancel() }
    }
    private val routePattern = Regex("/api/v1/(health|events-ticket|command-session|call/[a-z]+/[a-zA-Z]+)")
    private val mediaPattern = Regex("/api/v1/(assets|previews)/[A-Za-z0-9_-]{32}(/.*)?")
    private val nonce = UUID.randomUUID().toString()
    val prefix = "/media/$nonce"
    private fun active() = connections.gateway ?: throw Problem("offline", "请先连接电脑。")

    fun request(input: JSONObject, file: File?): JSONObject {
        val peer = active()
        if (peer.server != input.optString("serverId") || peer.fingerprint != input.optString("fingerprint"))
            throw Problem("changed", "已切换电脑。")
        val route = input.getString("route")
        require(routePattern.matches(route))
        val key = peer.login(connections.deviceId)
        val builder = Request.Builder().url(peer.origin + route).header("Authorization", "Bearer $key")
        if (route != "/api/v1/health") {
            val payload = input.getString("body")
            if (file == null) builder.post(payload.toRequestBody(jsonType))
            else {
                require(route == "/api/v1/call/assets/upload")
                builder.post(MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("command", payload)
                    .addFormDataPart("file", "attachment", file.asRequestBody()).build())
            }
        }
        val call = peer.client.newCall(builder.build())
        if (route == "/api/v1/health") call.timeout().timeout(4, java.util.concurrent.TimeUnit.SECONDS)
        if (route == "/api/v1/events-ticket") {
            call.timeout().timeout(if (peer.direct) 4L else 6L, java.util.concurrent.TimeUnit.SECONDS)
            tickets.add(call)
        }
        try {
            call.execute().use { response ->
                val data = response.body!!.string()
                if (response.code == 401 || (!response.isSuccessful &&
                    JSONObject(data).optJSONObject("problem")?.optString("code") == "unauthorized"))
                    peer.invalidate(key)
                if (peer !== connections.gateway) throw Problem("changed", "连接已变化，请刷新后重试。")
                return obj("ok" to response.isSuccessful, "data" to data, "origin" to peer.origin, "prefix" to prefix, "protocol" to peer.protocol)
            }
        } finally {
            tickets.remove(call)
        }
    }

    fun archive(url: String, destination: OutputStream) {
        val peer = active()
        val path = url.removePrefix(APP_ORIGIN + prefix)
        require(url == APP_ORIGIN + prefix + path && Regex("/api/v1/assets/[A-Za-z0-9_-]{32}").matches(path))
        peer.downloads.newCall(Request.Builder().url(peer.origin + path).build()).execute().use {
            check(it.isSuccessful && connections.gateway === peer)
            it.body!!.byteStream().copyTo(destination)
        }
    }

    fun resource(request: WebResourceRequest): WebResourceResponse {
        val peer = connections.gateway ?: return blocked()
        val path = request.url.encodedPath?.removePrefix(prefix) ?: return blocked()
        if (!mediaPattern.matches(path)) return blocked()
        val target = (peer.origin + path).toHttpUrl()
        if (target.encodedPath != path || target.query != null || target.fragment != null) return blocked()
        val builder = Request.Builder().url(target)
        request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.let {
            if (it.value.matches(Regex("bytes=[0-9]+-[0-9]*"))) builder.header("Range", it.value)
        }
        val response = peer.downloads.newCall(builder.build()).execute()
        if (!response.isSuccessful || response.body == null || connections.gateway !== peer) {
            if (BuildConfig.DEBUG) android.util.Log.d("DSakiko", "资源读取失败 HTTP " + response.code)
            response.close()
            return blocked()
        }
        val type = response.header("Content-Type")?.substringBefore(';') ?: "application/octet-stream"
        val headers = mutableMapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff",
            "Content-Security-Policy" to "sandbox; default-src 'none'")
        for (name in listOf("Content-Range","Content-Length","Accept-Ranges"))
            response.header(name)?.let { headers[name] = it }
        return WebResourceResponse(type, null, response.code,
            if (response.code == 206) "Partial Content" else "OK", headers, response.body!!.byteStream())
    }

    fun open(id: String, url: String) {
        val peer = active()
        val base = peer.origin.replaceFirst("https:", "wss:") + "/api/v1/events?ticket="
        require(url.startsWith(base) && Regex("[A-Za-z0-9_-]{32}").matches(url.removePrefix(base)))
        val started = android.os.SystemClock.elapsedRealtime()
        // 快速失败的回调可能先于 newWebSocket 返回。先完成登记，再让回调按实例移除。
        val expire = Runnable { opening.remove(id)?.cancel() }
        fun detach(socket: WebSocket) = synchronized(sockets) {
            timer.removeCallbacks(expire)
            opening.remove(id, socket)
            sockets.remove(id, socket)
        }
        val listener = object : WebSocketListener() {
            private fun event(type: String, data: String? = null) {
                emit(obj("socket" to id, "type" to type, "data" to data))
            }
            override fun onOpen(webSocket: WebSocket, response: Response) {
                synchronized(sockets) {
                    timer.removeCallbacks(expire)
                    if (!opening.remove(id, webSocket) || peer !== connections.gateway) {
                        webSocket.cancel()
                        return
                    }
                    connections.routes.connected(peer)
                }
                ConnectionMetrics.record(peer.attempt, "订阅连接", "ok", started)
                event("open")
            }
            override fun onMessage(webSocket: WebSocket, text: String) = event("message", text)
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // 收到接管通知就交给页面，不依赖关闭握手能否完成。
                if (code == 4009 && detach(webSocket))
                    emit(obj("socket" to id, "type" to "close", "code" to code))
                webSocket.close(1000, null)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (detach(webSocket)) event("close")
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                ConnectionMetrics.record(peer.attempt, "订阅中断", connectionFailure(t).code, started)
                if (detach(webSocket)) event("close")
            }
        }
        synchronized(sockets) {
            val socket = peer.client.newWebSocket(Request.Builder().url(url).build(), listener)
            sockets[id] = socket
            opening[id] = socket
            timer.postDelayed(expire, if (peer.direct) 4000L else 8000L)
        }
    }

    fun send(id: String, data: String) = sockets[id]?.send(data) == true
    fun closeSocket(id: String) { opening.remove(id); sockets.remove(id)?.cancel() }
    fun close() { sockets.keys.forEach(::closeSocket) }
}
