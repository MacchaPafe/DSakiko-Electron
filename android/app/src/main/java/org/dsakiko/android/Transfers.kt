package org.dsakiko.android

import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.Executor

// 按块接收页面读取的文件和录音，避免一次跨消息桥复制整个 64 MiB 的附件。
internal class Transfers(private val activity: ComponentActivity, private val workers: Executor) {
    private val directory = File(activity.cacheDir, "transfer")
    private val files = mutableMapOf<String, File>()
    private var writer: ((OutputStream) -> Unit)? = null
    private var callback: ((Boolean, Problem?) -> Unit)? = null
    private val save = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val done = callback ?: return@registerForActivityResult
        val write = writer
        callback = null
        writer = null
        if (uri == null || write == null) done(false, null)
        else workers.execute {
            runCatching {
                require(uri.scheme == "content" && uri.authority != activity.packageName + ".camera")
                checkNotNull(activity.contentResolver.openOutputStream(uri, "wt")).use(write)
            }.onSuccess { done(true, null) }.onFailure { done(false, Problem("save", "保存失败，请检查所选位置并重试。")) }
        }
    }

    init {
        directory.mkdirs()
        directory.listFiles()?.forEach { it.delete() }
    }

    fun export(name: String, write: (OutputStream) -> Unit, reply: (Boolean, Problem?) -> Unit) {
        if (callback != null) return reply(false, Problem("busy", "请先完成上一次保存。"))
        callback = reply
        writer = write
        runCatching { save.launch(name.substringAfterLast('/').take(150)) }.onFailure {
            writer = null
            callback = null
            reply(false, Problem("save", "无法打开系统保存窗口。"))
        }
    }

    @Synchronized fun begin(): String {
        require(files.size < 8)
        val id = UUID.randomUUID().toString()
        files[id] = File.createTempFile("upload-", ".tmp", directory)
        return id
    }

    @Synchronized fun append(input: JSONObject): Boolean {
        val file = checkNotNull(files[input.getString("upload")])
        val encoded = input.getString("data")
        require(encoded.length <= 262144 && input.getLong("offset") == file.length())
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        require(file.length() + bytes.size <= 64L * 1024 * 1024)
        file.appendBytes(bytes)
        return true
    }

    @Synchronized fun take(id: String) = files.remove(id)

    fun reset() {
        writer = null
        callback = null
        synchronized(this) {
            files.values.forEach { it.delete() }
            files.clear()
        }
    }
}
