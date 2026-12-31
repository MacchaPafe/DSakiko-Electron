package org.dsakiko.android

import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Build
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject

// WebView 占满窗口。系统栏和开孔只影响页面的操作区，剧情输入时仅移动回复区。
internal class AppWindow(
    private val activity: ComponentActivity,
    private val root: FrameLayout,
    private val publish: (JSONObject) -> Unit
) {
    private val bars by lazy { WindowCompat.getInsetsController(activity.window, root) }
    private var story = false
    private var overlay = false
    private var keyboard = false
    private var light = false
    var state = JSONObject()
        private set

    init {
        val transparent = SystemBarStyle.dark(Color.TRANSPARENT)
        activity.enableEdgeToEdge(statusBarStyle = transparent, navigationBarStyle = transparent)
        val window = activity.window
        window.isNavigationBarContrastEnforced = false
        if (Build.VERSION.SDK_INT < 35) {
            @Suppress("DEPRECATION")
            window.isStatusBarContrastEnforced = false
        }
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30)
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        // 预测返回会提前派发结束时的 Insets，取消后才恢复。不能用预告值重排舞台。
        val running = mutableSetOf<WindowInsetsAnimationCompat>()
        ViewCompat.setWindowInsetsAnimationCallback(root,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
                override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                    if (animation.typeMask and Type.ime() != 0) running.add(animation)
                }
                override fun onProgress(insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>): WindowInsetsCompat {
                    if (running.isNotEmpty()) applyInsets(insets)
                    return insets
                }
                override fun onEnd(animation: WindowInsetsAnimationCompat) {
                    if (running.remove(animation) && running.isEmpty()) ViewCompat.requestApplyInsets(root)
                }
            })
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            if (running.isEmpty()) applyInsets(insets)
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun applyInsets(insets: WindowInsetsCompat) {
        val safe = insets.getInsets(if (story) Type.displayCutout() else Type.systemBars() or Type.displayCutout())
        val ime = if (scanner) 0 else insets.getInsets(Type.ime()).bottom
        val closing = keyboard && ime == 0
        keyboard = ime > 0
        val resize = if (story || overlay) 0 else ime
        if (root.paddingBottom != resize) root.setPadding(0, 0, 0, resize)
        val next = obj("top" to safe.top, "bottom" to (if (keyboard && !overlay) 0 else safe.bottom),
            "left" to safe.left, "right" to safe.right, "keyboard" to keyboard, "overlay" to (ime - resize))
        if (state.toString() != next.toString()) {
            state = next
            publish(obj("insets" to next))
        }
        if (closing && story) root.post { if (story) bars.hide(Type.systemBars()) }
    }

    fun hideKeyboard(): Boolean {
        if (!keyboard) return false
        bars.hide(Type.ime())
        return true
    }

    private var scanner = false

    fun scanning(active: Boolean) {
        scanner = active
        if (active) hideKeyboard()
        ViewCompat.requestApplyInsets(root)
        palette(light)
    }

    fun palette(darkIcons: Boolean) {
        light = darkIcons
        bars.isAppearanceLightStatusBars = light && !story && !scanner
        bars.isAppearanceLightNavigationBars = light && !story && !scanner
    }

    // 舞台与设备面板自行移动输入区，其余页面仍由系统缩小视口。
    fun setOverlay(active: Boolean) {
        if (overlay == active) return
        overlay = active
        ViewCompat.requestApplyInsets(root)
    }

    fun setStory(active: Boolean) {
        if (story == active) return
        story = active
        activity.requestedOrientation = if (story) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        palette(light)
        if (story) bars.hide(Type.systemBars()) else bars.show(Type.systemBars())
        ViewCompat.requestApplyInsets(root)
    }
}
