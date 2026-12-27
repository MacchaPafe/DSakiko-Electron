package org.dsakiko.android

import java.io.EOFException
import java.io.InterruptedIOException
import java.net.SocketException
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import java.security.cert.CertificateNotYetValidException
import javax.net.ssl.SSLException

internal class PinnedKeyMismatch : CertificateException()

// 不依赖平台、本地化或 TLS 提供方的异常文案。明确的证书错误优先于外层断流。
internal fun connectionFailure(error: Throwable): Problem {
    val causes = generateSequence(error) { it.cause }.take(16).toList()
    return when {
        causes.any { it is PinnedKeyMismatch } -> Problem("identity", "电脑身份与配对记录不一致。")
        causes.any { it is CertificateExpiredException || it is CertificateNotYetValidException } ->
            Problem("certificate_time", "证书不在有效期内，请检查设备时间。")
        causes.any { it is CertificateException } -> Problem("tls", "未能建立安全连接。")
        causes.any { it is InterruptedIOException || it is SocketException || it is EOFException } ->
            Problem("offline", "连接中断，请检查电脑和网络。")
        causes.any { it is SSLException } -> Problem("tls", "未能建立安全连接。")
        else -> Problem("offline", "暂时找不到电脑。")
    }
}

// 只表示固定公钥的目标可达，不授予任何会话权限。
internal fun probeReachedGateway(status: Int, code: String?) =
    status in 200..299 || status == 401 || (status == 400 && code == "unauthorized")
