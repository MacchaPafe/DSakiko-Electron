package org.dsakiko.android

import android.util.Log
import java.io.File
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

// 只传入枚举、阶段和数字。日志目录不参与系统备份，写入异常不能影响重连。
internal class ConnectionJournal(private val directory: File) {
    private val writer = ThreadPoolExecutor(1, 1, 30L, TimeUnit.SECONDS,
        ArrayBlockingQueue(128), ThreadPoolExecutor.DiscardOldestPolicy()).apply {
        allowCoreThreadTimeOut(true)
    }
    fun log(message: String, detail: Boolean = true) {
        if (detail && !ConnectionMetrics.enabled) return
        val line = System.currentTimeMillis().toString() + " " + message + "\n"
        Log.i("DSakikoNet", message)
        writer.execute { runCatching { append(line) } }
    }
    internal fun append(line: String) {
        directory.mkdirs()
        val file = File(directory, "connection.log")
        if (file.length() + line.toByteArray().size > 1024 * 1024) {
            val previous = File(directory, "connection.1.log")
            val oldest = File(directory, "connection.2.log")
            if (oldest.exists()) check(oldest.delete())
            if (previous.exists()) check(previous.renameTo(oldest))
            check(file.renameTo(previous))
        }
        file.appendText(line)
    }
    fun close() = writer.shutdown()
}
