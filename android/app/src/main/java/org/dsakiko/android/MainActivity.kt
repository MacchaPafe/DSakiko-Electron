package org.dsakiko.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.webkit.*
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Executors


class MainActivity : ComponentActivity() {
    // 下载大文件不能占满文字、校验和恢复连接共用的工作线程。
    private val downloads = Executors.newFixedThreadPool(3)
    private val localStageOperations = setOf(
        "stageOpen", "stageHold", "stageVerify", "stageRelease", "stageUsage",
        "stageCommit", "historyRead", "historyWrite"
    )
    private val workers = Executors.newFixedThreadPool(6)
    private lateinit var container: FrameLayout
    private lateinit var display: AppWindow
    private lateinit var media: PageMedia
    private lateinit var transfers: Transfers
    private lateinit var alerts: ReplyAlerts
    private var foreground = false
    private lateinit var web: WebView
    private lateinit var scanner: Scanner
    private lateinit var connections: Connections
    private lateinit var transport: Transport
    private val updates by lazy { PackageUpdates(this) }
    private lateinit var stages: StageStore
    private var page: JavaScriptReplyProxy? = null
    private var ready = false
    private var permissionCallback: ((Boolean) -> Unit)? = null
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val callback = permissionCallback
        permissionCallback = null
        callback?.invoke(granted)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        container = FrameLayout(this)
        container.setBackgroundColor(Color.rgb(34,36,45))
        display = AppWindow(this, container) { deliver(page, it.toString()) }
        media = PageMedia(this)
        transfers = Transfers(this, workers)
        alerts = ReplyAlerts(this)
        setContentView(container)
        scanner = Scanner(this, container)
        connections = Connections(this)
        transport = Transport(connections) { event ->
            val message = event.toString()
            runOnUiThread { deliver(page, message) }
        }
        stages = StageStore(this, connections, transport)
        try {
            startPage()
        } catch (_: RuntimeException) { unavailable() }
    }

    private fun unavailable() {
        ready = true
        container.removeAllViews()
        val version = runCatching { WebViewCompat.getCurrentWebViewPackage(this)?.versionName }.getOrNull()
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(60, 60, 60, 60)
        }
        box.addView(TextView(this).apply {
            textSize = 17f
            text = getString(R.string.load_error, version ?: getString(R.string.unknown_version))
        })
        box.addView(Button(this).apply { setText(R.string.retry); setOnClickListener { recreate() } })
        container.addView(box)
    }

    private fun startPage() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return unavailable()
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
        }
        web.webChromeClient = media
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.isForMainFrame && request.url.toString() == "$APP_ORIGIN/index.html") return false
                if (request.isForMainFrame && request.hasGesture() &&
                    request.url.host != "appassets.androidplatform.net") openLink(request.url)
                return true
            }
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                return runCatching { route(request) }.getOrElse {
                    if (BuildConfig.DEBUG) android.util.Log.d("DSakiko", "资源读取失败 " + it.javaClass.simpleName)
                    blocked()
                }
            }
            override fun onPageStarted(view: WebView, url: String, icon: android.graphics.Bitmap?) {
                pageBack = false
                tracking = false
                updateBack()
                display.setStory(false) // 释放剧情方向锁
                display.setOverlay(false)
                media.reset()
                stages.releasePage()
                transfers.reset()
                ready = false
                page = null
                transport.close()
                view.postDelayed({ if (!ready && !isDestroyed) unavailable() }, 15000)
            }
        }
        WebViewCompat.addWebMessageListener(web, "Sakiko", setOf(APP_ORIGIN)) { _, msg, origin, main, reply ->
            if (main && origin.toString() == APP_ORIGIN && msg.type == androidx.webkit.WebMessageCompat.TYPE_STRING) {
                val input = runCatching { JSONObject(msg.data ?: "") }.getOrNull()
                if (input != null) dispatch(input, reply)
            }
        }
        container.addView(web)
        onBackPressedDispatcher.addCallback(this, back)
        web.loadUrl("$APP_ORIGIN/index.html")
    }

    private var pageBack = false
    private var scanning = false
    private var gesture = 0
    private var tracking = false
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            tracking = true
            gesture++
            web.evaluateJavascript("window.androidGesture?.('start',$gesture,${backEvent.swipeEdge})", null)
        }
        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (!tracking) return
            web.evaluateJavascript("window.androidGesture?.('move',$gesture,${backEvent.progress})", null)
        }
        override fun handleOnBackCancelled() {
            if (tracking) web.evaluateJavascript("window.androidGesture?.('cancel',$gesture)", null)
            tracking = false
            updateBack()
        }
        override fun handleOnBackPressed() {
            if (scanner.back() || display.hideKeyboard()) {
                handleOnBackCancelled()
                return
            }
            val action = if (tracking) "window.androidGesture?.('commit',$gesture)" else "window.androidBack?.()"
            tracking = false
            web.evaluateJavascript(action, null)
            updateBack()
        }
    }

    // 根页面不截获系统返回。手势中页面发生变化时仍由本次回调收尾。
    private fun updateBack() {
        back.isEnabled = pageBack || scanning || tracking
    }

    private fun route(request: WebResourceRequest): WebResourceResponse {
        val uri = request.url
        if (request.method != "GET" || uri.scheme != "https" || uri.authority != "appassets.androidplatform.net")
            return blocked()
        val path = uri.encodedPath ?: return blocked()
        if (path.startsWith("/stage/") && !request.isForMainFrame) return stages.read(path)
        if (path.startsWith(transport.prefix + "/") && !request.isForMainFrame) return transport.resource(request)
        if (!Regex("/(index\\.html|live2d\\.min\\.js|cubism/core5/live2dcubismcore\\.min\\.js|assets/[a-zA-Z0-9_.-]+)").matches(path))
            return blocked()
        val type = when (val ext = path.substringAfterLast('.')) {
            "js" -> "text/javascript"
            "wasm" -> "application/wasm"
            "svg" -> "image/svg+xml"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
        val headers = mapOf("X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store",
            "Content-Security-Policy" to "default-src 'none'; script-src $APP_ORIGIN/assets/ $APP_ORIGIN/cubism/ $APP_ORIGIN/live2d.min.js 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
        return WebResourceResponse(type, if (type.startsWith("text/")) "UTF-8" else null, 200,
            "OK", headers, assets.open(path.drop(1)))
    }

    private fun openLink(uri: Uri) {
        if (uri.scheme in listOf("https","http") && uri.host != null)
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
    }

    private fun allowed() = Build.VERSION.SDK_INT < 37 ||
        checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    private fun deliver(target: JavaScriptReplyProxy?, message: String) {
        if (!isDestroyed && target != null && target === page &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) target.postMessage(message)
    }

    private fun dispatch(input: JSONObject, reply: JavaScriptReplyProxy) {
        val id = input.optString("id")
        val op = input.optString("op")
        fun respond(value: Any? = null, error: Problem? = null) {
            val message = obj("id" to id, "value" to value, "error" to error?.let {
                obj("code" to it.code, "message" to it.detail)
            }).toString()
            runOnUiThread { deliver(reply, message) }
        }
        if (op == "init") {
            ready = true
            page = reply
            val info = connections.list().put("permitted", allowed()).put("pending", connections.resumePending())
                .put("insets", display.state).put("visible", interactive()).put("alerts", alerts.enabled())
                .put("connected", connections.gateway?.let { obj("protocol" to it.protocol, "serverId" to it.server, "fingerprint" to it.fingerprint, "deviceId" to connections.deviceId, "name" to it.computer) })
                .put("version", WebViewCompat.getCurrentWebViewPackage(this)?.versionName)
            return respond(info)
        }
        if (page !== reply) return
        when (op) {
            "backState" -> {
                pageBack = input.optBoolean("enabled")
                updateBack()
                return respond()
            }
            "appVersion" -> return respond(obj("version" to BuildConfig.VERSION_NAME, "code" to BuildConfig.VERSION_CODE,
                "updates" to (!BuildConfig.DEBUG && BuildConfig.INDEX_KEY.isNotBlank())))
            "exportUpdate" -> {
                transfers.export("DSakiko.apk", { updates.export(input.optString("sha256"), it) }) { ok, err -> respond(ok, err) }
                return
            }
            "installSettings" -> {
                runCatching {
                    startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                }.onFailure { return respond(error = Problem("update", "无法打开安装来源设置，请在系统设置中查看。")) }
                return respond()
            }
            "traceMode" -> { ConnectionMetrics.configure(input.optBoolean("enabled")); return respond() }
            "routeStatus" -> return respond(if (ConnectionMetrics.enabled) connections.routes.snapshot() else null)
            "routeLost" -> { connections.routes.disconnected(connections.gateway); return respond() }
            "routeReset" -> { connections.routes.reset(); transport.cancelOpening(); return respond() }
            "routeHealthy" -> { connections.routes.healthy(); return respond() }
            "traceRead" -> return respond(ConnectionMetrics.snapshot())
            "cancelUpdate" -> { updates.cancel(); return respond() }
            "permitted" -> return respond(allowed())
            "permission" -> {
                if (allowed()) return respond(true)
                if (permissionCallback != null) return respond(false)
                permissionCallback = { respond(it) }
                permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
                return
            }
            "settings" -> {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                return respond()
            }
            "scan", "photo" -> {
                scanning = true
                updateBack()
                display.scanning(true)
                runCatching {
                    scanner.scan(op == "photo", input.optBoolean("candidate")) {
                        scanning = false
                        updateBack()
                        display.scanning(false)
                        respond(it)
                    }
                }.onFailure {
                    scanning = false
                    updateBack()
                    display.scanning(false)
                    respond("")
                }
                return
            }
            "link" -> {
                openLink(Uri.parse(input.optString("url")))
                return respond()
            }
            "computers" -> return respond(connections.list().put("permitted", allowed()))
            "disconnect", "handoff" -> {
                // 先使旧页面失效。关闭订阅产生的事件不能再让它触发自动连接。
                page = null
                connections.routes.invalidate()
                display.setStory(false) // 释放剧情方向锁
                display.setOverlay(false)
                workers.execute {
                    transport.close()
                    if (op == "disconnect") connections.disconnect()
                    runOnUiThread { if (!isDestroyed) web.loadUrl("$APP_ORIGIN/index.html") }
                }
                return
            }
            "story" -> { display.setStory(input.optBoolean("active")); return respond() }
            "imeOverlay" -> { display.setOverlay(input.optBoolean("active")); return respond() }
            "palette" -> { display.palette(input.optBoolean("light")); return respond() }
            "alerts" -> {
                alerts.toggle(input.optBoolean("active")) { respond(it) }
                return
            }
            "reply" -> {
                if (!foreground && connections.gateway != null) alerts.show()
                return respond()
            }
            "export" -> {
                val url = input.optString("url")
                if (url.isEmpty()) {
                    val data = input.optString("content")
                    transfers.export(input.optString("filename", "data.json"), { it.write(data.toByteArray()) }) { ok, err -> respond(ok, err) }
                } else transfers.export("对话.dsakiko-chat.zip", { transport.archive(url, it) }) { ok, err -> respond(ok, err) }
                return
            }
            "send" -> return respond(transport.send(input.optString("socket"), input.optString("text")))
            "close" -> { transport.closeSocket(input.optString("socket")); return respond() }
        }
        val warmToken = if (op == "warm") connections.routes.warmToken() else 0L
        val executor = when (op) {
            "stageDownload" -> downloads
            "eventInstance" -> EventInstances.executor
            else -> workers
        }
        executor.execute {
            try {
                if (op !in localStageOperations &&
                    op !in listOf("eventInstance","checkUpdate","downloadUpdate","installUpdate","cancel","forget","discardUpload","stageDelete") &&
                    !allowed())
                    throw Problem("permission", "请允许访问局域网后重试。")
                val value: Any = when (op) {
                    "checkUpdate","downloadUpdate","installUpdate" -> updates.run(op, input)
                    in localStageOperations, "stageDownload" -> stages.run(op, input)
                    "stageDelete" -> {
                        stages.run(op, input)
                        connections.discard(input.getString("serverId"), input.getString("fingerprint"))
                        true
                    }
                    "eventInstance" -> EventInstances.allocate(
                        getSharedPreferences("event-instances", MODE_PRIVATE),
                        input.getString("serverId"), input.getString("deviceId")
                    )
                    "nearby" -> {
                        connections.discover { device ->
                            val event = obj("found" to device, "search" to input.getString("search")).toString()
                            runOnUiThread { deliver(reply, event) }
                        }
                        true
                    }
                    "requestNearby" -> connections.requestNearby(input)
                    "pair" -> connections.pair(input)
                    "poll" -> connections.poll()
                    "warm" -> { connections.warm(warmToken); true }
                    "resume" -> connections.resume(input.getString("serverId"), input.getString("fingerprint"))
                    "connect" -> connections.connect(input.getString("serverId"), input.optString("origin"))
                    "cancel" -> { connections.cancel(); true }
                    "forget" -> { connections.forget(input.getString("serverId")); true }
                    "beginUpload" -> transfers.begin()
                    "appendUpload" -> transfers.append(input)
                    "discardUpload" -> { transfers.take(input.getString("upload"))?.delete(); true }
                    "request" -> {
                        val file = if (input.has("upload")) checkNotNull(transfers.take(input.getString("upload"))) else null
                        try { transport.request(input, file) } finally { file?.delete() }
                    }
                    "open" -> { transport.open(input.getString("socket"), input.getString("url")); true }
                    else -> throw Problem("invalid", "操作不可用。")
                }
                respond(value)
            } catch (e: Exception) {
                if (BuildConfig.DEBUG) android.util.Log.d("DSakiko", "$op: " + (if (e is Problem) e.code else e.javaClass.simpleName))
                respond(error = when (e) {
                    is Problem -> e
                    is IOException -> connectionFailure(e)
                    else -> Problem("invalid", "操作失败，请检查配对信息和设备环境。")
                })
            }
        }
    }

    private val networks by lazy {
        NetworkWatch(getSystemService(ConnectivityManager::class.java)) { state ->
            if (foreground) {
                connections.routes.environment(state)
                transport.cancelOpening()
                if (allowed()) deliver(page, obj("networkAvailable" to state.online).toString())
            }
        }
    }

    private fun visibility(visible: Boolean) {
        connections.routes.foreground(visible)
        if (!visible) transport.cancelOpening()
        deliver(page, obj("visible" to visible, "alerts" to alerts.enabled()).toString())
    }

    private fun interactive() = foreground &&
        getSystemService(android.os.PowerManager::class.java).isInteractive &&
        !getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked

    private val screen = object : android.content.BroadcastReceiver() {
        override fun onReceive(context: android.content.Context, intent: Intent) {
            visibility(interactive() && intent.action != Intent.ACTION_SCREEN_OFF)
        }
    }

    override fun onStart() {
        super.onStart()
        foreground = true
        val filter = android.content.IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        registerReceiver(screen, filter)
        networks.start()
        alerts.clear()
        if (::web.isInitialized) web.onResume()
        visibility(interactive())
    }

    override fun onStop() {
        foreground = false
        unregisterReceiver(screen)
        networks.stop()
        visibility(false)
        if (::web.isInitialized) web.onPause()
        super.onStop()
    }

    override fun onDestroy() {
        page = null
        media.reset()
        transfers.reset()
        scanner.close()
        transport.close()
        connections.close()
        downloads.shutdownNow()
        workers.shutdownNow()
        updates.cancel()
        stages.close()
        if (::web.isInitialized) {
            container.removeView(web)
            web.destroy()
        }
        super.onDestroy()
    }
}
