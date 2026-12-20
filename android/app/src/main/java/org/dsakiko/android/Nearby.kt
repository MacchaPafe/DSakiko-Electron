package org.dsakiko.android

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager

// 探测只读取自签证书，不发送 HTTP、标识或凭据。首次看到的公钥只作为候选，
// 后续调用始终固定该公钥。已保存身份必须精确匹配，新设备需双方核对数字并在电脑批准。
private object CandidateCertificate : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.singleOrNull() ?: throw CertificateException()
        leaf.checkValidity()
        if (leaf.publicKey.algorithm != "EC") throw CertificateException()
        leaf.verify(leaf.publicKey)
    }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
        throw CertificateException()
    }
    override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
}

internal fun candidatePin(origin: String): String {
    val url = checkedOrigin(origin).toHttpUrl()
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(CandidateCertificate), null) }
    (tls.socketFactory.createSocket() as SSLSocket).use { socket ->
        socket.soTimeout = 1800
        socket.enabledProtocols = arrayOf("TLSv1.3")
        socket.connect(InetSocketAddress(url.host, url.port), 1500)
        socket.startHandshake()
        return MessageDigest.getInstance("SHA-256").digest(socket.session.peerCertificates.first().publicKey.encoded).base64()
    }
}

private fun wire(label: String, fields: List<String>) =
    JSONArray(listOf("dsakiko/nearby/$label/v1") + fields).toString().replace("\\/","/")

private fun hash(label: String, fields: List<String>) =
    MessageDigest.getInstance("SHA-256").digest(wire(label, fields).toByteArray())

internal fun Gateway.nearby(step: String, data: JSONObject = JSONObject()): JSONObject =
    exchange("nearby", data.put("step", step).put("fingerprint", fingerprint))

// 电脑和手机各自产生随机数。手机先承诺，收到电脑的随机数后只为这一份申请签名。
internal fun Gateway.requestNearby(name: String): JSONObject {
    val nonce = ByteArray(32).apply { SecureRandom().nextBytes(this) }.base64()
    val key = Identity.publicKey(alias)
    val fields = listOf(server, fingerprint, key, name, nonce)
    val start = nearby("begin", obj("commitment" to hash("commit", fields).base64(), "publicKey" to key, "name" to name))
    if (start.optBoolean("waiting")) return obj("waiting" to true)
    val id = UUID.fromString(start.getString("id")).toString()
    val challenge = start.getString("challenge")
    require(Regex("[A-Za-z0-9_-]{43}").matches(challenge))
    val transcript = fields + listOf(id, challenge)
    val signature = Identity.sign(alias, wire("proof", transcript))
    val result = nearby("confirm", obj("id" to id, "nonce" to nonce, "signature" to signature))
    val number = java.nio.ByteBuffer.wrap(hash("compare", transcript)).int.toUInt() % 1000000u
    return obj("deviceId" to UUID.fromString(result.getString("deviceId")).toString(),
        "requestId" to id, "digits" to number.toString().padStart(6, '0'))
}
