package org.dsakiko.android

import android.os.SystemClock
import okhttp3.Call
import okhttp3.Connection
import okhttp3.EventListener
import okhttp3.Handshake
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy

// 只接收固定的阶段名和分类，不保存地址、请求对象、响应内容或异常文本。
internal object ConnectionMetrics {
    private val samples = ArrayDeque<JSONObject>()
    @Volatile var enabled = false
        private set
    private var serial = 0L

    @Synchronized fun configure(value: Boolean) {
        enabled = value
        if (!value) samples.clear()
    }

    @Synchronized fun attempt() = ++serial
    @Synchronized fun snapshot() = JSONArray(samples.toList().asReversed())

    @Synchronized fun record(id: Long, phase: String, status: String, start: Long) {
        if (!enabled) return
        if (samples.size >= 40) samples.removeFirst()
        samples.addLast(obj("phase" to "#$id $phase", "status" to status,
            "ms" to (SystemClock.elapsedRealtime() - start)))
    }

    fun listener(id: Long): EventListener {
        if (!enabled) return EventListener.NONE
        return object : EventListener() {
            var start = SystemClock.elapsedRealtime()
            var stage = "连接"
            override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
                start = SystemClock.elapsedRealtime()
                stage = "TCP"
            }
            override fun secureConnectStart(call: Call) {
                record(id, stage, "ok", start)
                start = SystemClock.elapsedRealtime()
                stage = "TLS"
            }
            override fun secureConnectEnd(call: Call, handshake: Handshake?) {
                record(id, stage, "ok", start)
                stage = "请求"
                start = SystemClock.elapsedRealtime()
            }
            override fun connectionAcquired(call: Call, connection: Connection) {
                if (stage == "连接") record(id, stage, "复用", start)
                stage = "请求"
            }
            override fun callFailed(call: Call, ioe: IOException) {
                record(id, stage, connectionFailure(ioe).code, start)
            }
        }
    }
}
