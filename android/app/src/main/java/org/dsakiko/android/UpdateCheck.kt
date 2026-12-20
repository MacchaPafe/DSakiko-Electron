package org.dsakiko.android

import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

internal enum class IndexOutcome(val description: String) {
    VERIFIED("更新信息已验证"),
    MISSING("未找到更新索引"),
    HTTP("服务器返回异常状态"),
    TIMEOUT("连接或读取超时"),
    DNS("无法解析域名"),
    TLS("安全连接失败"),
    CONNECT("无法连接服务器"),
    NETWORK("网络连接中断"),
    SIGNATURE("更新索引签名校验失败"),
    INVALID("更新信息格式或内容不符合要求")
}

internal data class IndexAttempt(
    val source: String, val httpCode: Int?, val elapsedMs: Long, val outcome: IndexOutcome
)

internal class InvalidIndexSignature : IllegalArgumentException()

/** 一个已验证的来源即可完成检查。没有可用结果时，校验问题不能被另一个来源的 404 掩盖。 */
internal data class IndexCheck<T : Any>(val value: T?, val attempts: List<IndexAttempt>) {
    val emptyChannel = attempts.isNotEmpty() && attempts.all { it.outcome == IndexOutcome.MISSING }
    val problem: String? get() = when {
        value != null || emptyChannel -> null
        attempts.any { it.outcome == IndexOutcome.SIGNATURE || it.outcome == IndexOutcome.INVALID } ->
            "更新信息校验失败，已停止更新。"
        attempts.any { it.outcome == IndexOutcome.MISSING } ->
            if (attempts.any { it.outcome == IndexOutcome.HTTP }) "暂未发现更新，部分更新源暂不可用。"
            else "暂未发现更新，部分更新源无法连接。"
        attempts.any { it.outcome == IndexOutcome.HTTP } ->
            "检查更新失败，更新源暂不可用，请稍后重试。"
        else -> "检查更新失败，请检查网络连接。"
    }
}

/** 只记录来源名与固定描述，不把响应正文、请求地址或系统异常传到页面。 */
internal fun <T : Any> checkUpdateSources(
    sources: Map<String, String>,
    cancelled: () -> Boolean,
    fetch: (String, (Int) -> Unit) -> T
): IndexCheck<T> {
    val attempts = mutableListOf<IndexAttempt>()
    for ((source, url) in sources) {
        if (cancelled()) throw Problem("cancelled", "已取消检查。")
        val start = System.nanoTime()
        var code: Int? = null
        var value: T? = null
        val outcome = try {
            value = fetch(url) { code = it }
            IndexOutcome.VERIFIED
        } catch (e: Exception) {
            when {
                code == 404 -> IndexOutcome.MISSING
                code != null && code !in 200..299 -> IndexOutcome.HTTP
                e is SocketTimeoutException -> IndexOutcome.TIMEOUT
                e is UnknownHostException -> IndexOutcome.DNS
                e is SSLException -> IndexOutcome.TLS
                e is ConnectException -> IndexOutcome.CONNECT
                e is IOException -> IndexOutcome.NETWORK
                e is InvalidIndexSignature -> IndexOutcome.SIGNATURE
                else -> IndexOutcome.INVALID
            }
        }
        if (cancelled()) throw Problem("cancelled", "已取消检查。")
        attempts.add(IndexAttempt(source, code, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start), outcome))
        if (value != null) return IndexCheck(value, attempts)
    }
    return IndexCheck(null, attempts)
}
