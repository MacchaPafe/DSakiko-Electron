package org.dsakiko.android

import android.net.*
import android.os.Handler
import android.os.Looper
import java.net.InetAddress

internal data class NetworkView(
    val online: Boolean = true,
    val kind: String = "未知",
    val local: Boolean = true,
    val networks: Set<Network> = emptySet(),
    val primary: Network? = null,
    val direct: Set<IpPrefix> = emptySet(),
    val routes: Set<IpPrefix> = emptySet()
) {
    fun sameLan(ip: InetAddress) = direct.any { it.contains(ip) }
}

// 默认网络可能一直是同一个 VPN。另观察物理网络，不申请新的网络，也不改变流量路由。
internal class NetworkWatch(
    private val manager: ConnectivityManager,
    private val changed: (NetworkView) -> Unit
) {
    private val handler = Handler(Looper.getMainLooper())
    private class Link {
        var caps: NetworkCapabilities? = null
        var properties: LinkProperties? = null
        var blocked = false
    }
    private val links = mutableMapOf<Network, Link>()
    private var primary: Network? = null
    private var registrations = listOf<ConnectivityManager.NetworkCallback>()
    private var previous: NetworkView? = null
    private var complete = false
    private val publish = Runnable {
        val state = snapshot()
        if (previous != state) {
            previous = state
            changed(state)
        }
    }
    private fun schedule() {
        // 合并同一批能力和路由变更，持续的信号变化也不能无限推迟通知。
        if (!handler.hasCallbacks(publish)) handler.postDelayed(publish, 100)
    }
    private inner class Observer(private val default: Boolean) : ConnectivityManager.NetworkCallback() {
        private fun update(network: Network, change: Link.() -> Unit) {
            if (this !in registrations) return
            links.getOrPut(network) { Link() }.change()
            schedule()
        }
        override fun onAvailable(network: Network) = update(network) {
            if (default) {
                // 默认回调切到另一网络时不保证补发旧网络的 onLost。
                primary?.takeIf { it != network && it !in physical }?.let { links.remove(it) }
                primary = network
            } else physical.add(network)
        }
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
            update(network) { this.caps = caps }
        override fun onLinkPropertiesChanged(network: Network, props: LinkProperties) =
            update(network) { properties = props }
        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) =
            update(network) { this.blocked = blocked }
        override fun onLost(network: Network) {
            if (this !in registrations) return
            if (default && primary == network) primary = null
            if (!default) physical.remove(network)
            if (network != primary && network !in physical) links.remove(network)
            schedule()
        }
    }
    private val physical = mutableSetOf<Network>()
    private fun snapshot(): NetworkView {
        val active = links.filterValues { !it.blocked }
        val kinds = mutableSetOf<String>()
        val direct = mutableSetOf<IpPrefix>()
        val routes = mutableSetOf<IpPrefix>()
        for ((network, link) in active) {
            val caps = link.caps ?: continue
            val wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            val wired = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            val vpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            if (!vpn || physical.isEmpty()) {
                if (wifi) kinds.add("Wi-Fi")
                if (wired) kinds.add("以太网")
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) kinds.add("蜂窝")
            }
            if (vpn) kinds.add("VPN")
            for (route in link.properties?.routes.orEmpty()) {
                if (route.isDefaultRoute) continue
                if (android.os.Build.VERSION.SDK_INT >= 33 && route.type != RouteInfo.RTN_UNICAST) continue
                routes.add(route.destination)
                if (!vpn && (wifi || wired) && network in physical && !route.hasGateway())
                    direct.add(route.destination)
            }
        }
        val lan = !complete || kinds.none { it == "蜂窝" } || "Wi-Fi" in kinds || "以太网" in kinds
        return NetworkView(!complete || active.isNotEmpty(), kinds.sorted().joinToString(" + ").ifEmpty { "未知" },
            lan, active.keys.toSet(), primary, direct, routes)
    }
    fun start() {
        if (registrations.isNotEmpty()) return
        val main = Observer(true)
        val other = Observer(false)
        val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR).build()
        registrations = listOf(main, other)
        complete = runCatching {
            manager.registerDefaultNetworkCallback(main, handler)
            manager.registerNetworkCallback(request, other, handler)
        }.isSuccess
        schedule()
    }
    fun stop() {
        registrations.forEach { runCatching { manager.unregisterNetworkCallback(it) } }
        registrations = emptyList()
        handler.removeCallbacks(publish)
        links.clear()
        physical.clear()
        primary = null
        previous = null
    }
}
