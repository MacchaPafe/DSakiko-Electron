package org.dsakiko.android

import android.net.InetAddresses
import android.os.SystemClock
import okhttp3.ConnectionPool
import okhttp3.ConnectionSpec
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.TlsVersion
import org.json.JSONArray
import org.json.JSONObject
import java.net.Proxy
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal class Problem(val code: String, val detail: String) : Exception(detail)
internal fun obj(vararg fields: Pair<String, Any?>) = JSONObject().apply {
    fields.forEach { (name, value) -> put(name, value ?: JSONObject.NULL) }
}

internal fun checkedOrigin(origin: String): String {
    val url = origin.toHttpUrl()
    require(url.isHttps && InetAddresses.isNumericAddress(url.host) && url.port >= 1024)
    require(url.toString() == "$origin/")
    return origin
}

// 局域网证书随电脑安装生成，DHCP 会改变地址。每次握手只信任本次连接固定的这一个 SPKI。
private class PinnedPeer(val pin: String) : X509TrustManager {
    fun matches(leaf: X509Certificate): Boolean =
        MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded).base64() == pin

    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException()
        leaf.checkValidity()
        if (!matches(leaf)) throw PinnedKeyMismatch()
    }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
        throw CertificateException()
    }
    override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
}

internal fun pinnedClient(origin: String, pin: String): OkHttpClient {
    val host = checkedOrigin(origin).toHttpUrl().host
    val trust = PinnedPeer(pin)
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val spec = ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS).tlsVersions(TlsVersion.TLS_1_3).build()
    return OkHttpClient.Builder()
        .sslSocketFactory(tls.socketFactory, trust)
        .hostnameVerifier { name, session ->
            name == host && trust.matches(session.peerCertificates[0] as X509Certificate)
        }
        .connectionSpecs(listOf(spec)).proxy(Proxy.NO_PROXY)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        // 电脑短时间内就会清理空闲 HTTP 连接。避免下次输入和延迟动作复用半关闭的连接。
        .connectionPool(ConnectionPool(5, 3, TimeUnit.SECONDS))
        .connectTimeout(4, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS)
        .build()
}

internal val jsonType = "application/json; charset=utf-8".toMediaType()

// 取消请求和回收空闲 TLS 连接都可能写入套接字。清理队列独立于即将被销毁的 Activity，
// 只持有旧网关的客户端，不能在任务执行时再读取当前连接。
private val gatewayCleanup = Executors.newSingleThreadExecutor { task ->
    Thread(task, "GatewayCleanup").apply { isDaemon = true }
}

internal fun closeGatewayClient(client: OkHttpClient) {
    gatewayCleanup.execute {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
    }
}

internal class Gateway(val origin: String, val server: String, val fingerprint: String, val alias: String, val direct: Boolean = false) {
    // 每个候选连接有独立的序号，区分并发探测结果。
    val attempt = ConnectionMetrics.attempt()
    val client = pinnedClient(origin, fingerprint).newBuilder()
        .connectTimeout(if (direct) 1500L else 4000L, TimeUnit.MILLISECONDS)
        .eventListenerFactory { ConnectionMetrics.listener(attempt) }.build()
    // 仅无副作用的资源 GET 允许网络库在空闲连接失效时重连。命令与握手始终只提交一次。
    val downloads = client.newBuilder().retryOnConnectionFailure(true).build()
    private val auth = client.newBuilder().callTimeout(if (direct) 5L else 9L, TimeUnit.SECONDS).build()
    private var credential = ""
    private var until = 0L
    private var pairedId = ""
    var protocol = JSONObject()
        private set

    var computer = ""
        private set

    internal fun exchange(action: String, body: JSONObject): JSONObject {
        body.put("serverId", server)
        val request = Request.Builder().url("$origin/api/v1/auth/$action")
            .post(body.toString().toRequestBody(jsonType)).build()
        auth.newCall(request).execute().use { response ->
            val source = response.body!!.source()
            require(!source.request(16385))
            val result = JSONObject(source.readUtf8())
            result.optJSONObject("problem")?.let { throw Problem(it.getString("code"), it.getString("message")) }
            return result.getJSONObject("value")
        }
    }

    // 只核对 TLS，不携带令牌、不申请挑战，只有获选的地址才能发起登录。
    fun probeAddress() {
        val call = client.newCall(Request.Builder().url("$origin/api/v1/health").build())
        call.timeout().timeout(if (direct) 2500L else 5000L, TimeUnit.MILLISECONDS)
        call.execute().use { response ->
            // 手机网关把未携带令牌的健康检查包装为 400 + unauthorized。
            // 只解析有界错误正文。探测通过仍须完成独立的设备登录。
            val code = if (response.code == 400) {
                val source = response.body?.source() ?: throw java.io.IOException()
                if (source.request(4097)) throw java.io.IOException()
                val body = source.readUtf8()
                try {
                    JSONObject(body).optJSONObject("problem")?.optString("code")
                } catch (_: org.json.JSONException) { null }
            } else null
            if (!probeReachedGateway(response.code, code)) throw java.io.IOException()
        }
    }

    fun pair(invitation: String, name: String): JSONObject {
        val key = Identity.publicKey(alias)
        val message = JSONArray(listOf("dsakiko/pair/v2", server, invitation, name, key))
        return exchange("pair", obj("invitation" to invitation, "name" to name,
            "publicKey" to key, "signature" to Identity.sign(alias, message.toString().replace("\\/","/"))))
    }

    @Synchronized fun login(device: String): String {
        if (device == pairedId && SystemClock.elapsedRealtime() < until) return credential
        val start = SystemClock.elapsedRealtime()
        val challenge = exchange("challenge", obj("deviceId" to device)).getString("challenge")
        val message = JSONArray(listOf("dsakiko/session/v2", server, device, challenge))
        val request = obj("deviceId" to device, "challenge" to challenge,
            "signature" to Identity.sign(alias, message.toString().replace("\\/","/")),
            "protocol" to obj("minimum" to 1, "maximum" to 1,
                "capabilities" to JSONArray(listOf("chat","live2d","model-manifest","story-mode","offline-stage","offline-history","submission-receipt","stage-directory","conditional-text","event-probe","guide-window","event-takeover"))))
        val session = exchange("session", request)
        val selected = session.optJSONObject("protocol")
        if (selected?.optInt("version") != 1 || selected.optJSONArray("capabilities")?.let { caps ->
                (0 until caps.length()).any { caps.optString(it) == "chat" }
            } != true)
            throw Problem("update_desktop", "电脑端版本过旧，请更新电脑端后再连接。")
        computer = session.optString("computer").take(64)
        protocol = selected
        val ttl = session.getLong("ttlMs")
        require(ttl > 0)
        pairedId = device
        credential = session.getString("accessToken")
        until = start + ttl - minOf(30000L, ttl / 4)
        return credential
    }

    @Synchronized fun invalidate(token: String) {
        if (token == credential) until = 0
    }

    fun close() = closeGatewayClient(client)
}
