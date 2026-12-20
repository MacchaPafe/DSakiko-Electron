package org.dsakiko.android

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import android.os.SystemClock

// 发现结果只提供候选 IP。单次前台扫描限制时间，按顺序解析以兼容旧系统的单解析器。
@Suppress("DEPRECATION")
internal class Discovery(context: Context) {
    private val nsd = context.getSystemService(NsdManager::class.java)

    @Synchronized fun search(found: ((String, String) -> Unit)? = null): Map<String, String> {
        val services = LinkedBlockingQueue<NsdServiceInfo>(24)
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) {}
            override fun onStartDiscoveryFailed(type: String, code: Int) {}
            override fun onStopDiscoveryFailed(type: String, code: Int) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onServiceLost(info: NsdServiceInfo) { services.remove(info) }
            override fun onServiceFound(info: NsdServiceInfo) { services.offer(info) }
        }
        val result = linkedMapOf<String, String>()
        try {
            nsd.discoverServices("_dsakiko._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
            val end = SystemClock.elapsedRealtime() + 3500
            while (SystemClock.elapsedRealtime() < end) {
                val service = services.poll(if (result.isEmpty()) 2200 else 500, TimeUnit.MILLISECONDS) ?: break
                val latch = CountDownLatch(1)
                var resolved: NsdServiceInfo? = null
                nsd.resolveService(service, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, code: Int) = latch.countDown()
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        resolved = info
                        latch.countDown()
                    }
                })
                if (!latch.await(1200, TimeUnit.MILLISECONDS)) break
                val info = resolved ?: continue
                val ip = info.host?.hostAddress ?: continue
                if (info.port !in 1024..65535 || '%' in ip) continue
                val host = if (':' in ip) "[$ip]" else ip
                val origin = "https://$host:${info.port}"
                val label = info.serviceName.removePrefix("DSakiko · ").take(80)
                if (result.put(origin, label) == null) found?.invoke(origin, label)
            }
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }
        return result
    }

}
