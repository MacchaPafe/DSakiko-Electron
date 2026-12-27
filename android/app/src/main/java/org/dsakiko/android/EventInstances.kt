package org.dsakiko.android

import android.content.SharedPreferences
import java.util.concurrent.Executors

// 所有 Activity 共用队列，按页面请求顺序落盘。提交失败时不把未持久化的编号交给页面。
internal object EventInstances {
    val executor = Executors.newSingleThreadExecutor()

    // KTX edit 不返回 commit 的结果，不能用它判断编号是否成功落盘。
    @android.annotation.SuppressLint("UseKtx")
    fun allocate(prefs: SharedPreferences, server: String, device: String): Long {
        require(server.isNotBlank() && device.isNotBlank())
        val key = "event:$server:$device"
        return reserve(prefs.getLong(key, 0L)) { prefs.edit().putLong(key, it).commit() }
    }

    internal fun reserve(previous: Long, save: (Long) -> Boolean): Long {
        // 号码还要经由 WebView 的 JavaScript Number 传递。
        if (previous !in 0L until 9007199254740991L || !save(previous + 1))
            throw Problem("event_instance", "无法保存连接编号，请检查手机存储后重试。")
        return previous + 1
    }
}
