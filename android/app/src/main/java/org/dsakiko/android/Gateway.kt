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
        if (!matches(leaf)) throw CertificateException("服务器公钥不匹配")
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
        .pingInterval(15, TimeUnit.SECONDS).build()
}

internal val jsonType = "application/json; charset=utf-8".toMediaType()

internal class Gateway(val origin: String, val server: String, val fingerprint: String, val alias: String) {
    val client = pinnedClient(origin, fingerprint)
    // 仅无副作用的资源 GET 允许网络库在空闲连接失效时重连。命令与握手始终只提交一次。
    val downloads = client.newBuilder().retryOnConnectionFailure(true).build()
    private val auth = client.newBuilder().callTimeout(9, TimeUnit.SECONDS).build()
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
                "capabilities" to JSONArray(listOf("chat","live2d","model-manifest","story-mode","offline-stage","offline-history","submission-receipt"))))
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

    fun close() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
    }
}
