package org.dsakiko.android

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationCompat

// 不启动后台服务。只在既有连接收到完成事件时提示，通知不含角色、设备或消息内容。
internal class ReplyAlerts(private val activity: ComponentActivity) {
    private val manager = activity.getSystemService(NotificationManager::class.java)
    private val prefs = activity.getSharedPreferences("notifications", 0)
    private var pending: ((Boolean) -> Unit)? = null
    private val permission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        val callback = pending
        pending = null
        callback?.invoke(save(it))
    }
    private val channel = "replies"
    fun enabled() = prefs.getBoolean(channel, false) && manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE

    private fun save(value: Boolean): Boolean {
        prefs.edit().putBoolean(channel, value).apply()
        if (!value) clear()
        return enabled()
    }

    fun toggle(active: Boolean, result: (Boolean) -> Unit) {
        if (!active) return result(save(false))
        manager.createNotificationChannel(NotificationChannel(channel, "对话回复", NotificationManager.IMPORTANCE_DEFAULT))
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (pending != null) return result(false)
            pending = result
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else result(save(true))
    }

    fun show() {
        if (!enabled()) return
        val open = Intent(activity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val tap = PendingIntent.getActivity(activity, 1, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val note = NotificationCompat.Builder(activity, channel)
            .setSmallIcon(R.drawable.dstar).setContentTitle(activity.getString(R.string.app_name))
            .setContentText("收到新的回复").setContentIntent(tap).setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build()
        runCatching { manager.notify(1, note) }
    }
    fun clear() = manager.cancel(1)
}
