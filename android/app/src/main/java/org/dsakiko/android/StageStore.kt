package org.dsakiko.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.webkit.WebResourceResponse
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

private val hashPattern = Regex("[a-f0-9]{64}")
private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

/** 每台配对电脑的资源独立寻址。票据只用于下载，离线读取只接受本次页面的随机前缀和文件摘要。 */
internal class StageStore(
    private val context: Context, private val connections: Connections, private val transport: Transport
) {
    private val stores = ConcurrentHashMap<String, Library>()
    private val root = File(context.noBackupFilesDir, "stages")
    private val prefix = "/stage/" + UUID.randomUUID() + "/"

    private fun library(input: JSONObject): Library {
        val server = input.getString("serverId")
        val pin = input.getString("fingerprint")
        require(connections.known(server, pin))
        val scope = MessageDigest.getInstance("SHA-256").digest("$server:$pin".toByteArray()).hex()
        return stores.computeIfAbsent(scope) { Library(File(root, scope), APP_ORIGIN + prefix + scope + "/") }
    }

    fun read(path: String): WebResourceResponse {
        if (!path.startsWith(prefix)) return blocked()
        val parts = path.removePrefix(prefix).split('/')
        if (parts.size != 2 || !hashPattern.matches(parts[1])) return blocked()
        val file = stores[parts[0]]?.file(parts[1]) ?: return blocked()
        if (!file.isFile) return blocked()
        return WebResourceResponse("application/octet-stream", null, 200, "OK",
            mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff",
                "Content-Security-Policy" to "sandbox; default-src 'none'"), file.inputStream())
    }

    fun run(op: String, input: JSONObject): Any {
        val library = library(input)
        return try {
            when (op) {
                "stageOpen" -> library.open()
                "stageUsage" -> library.usage()
                "historyRead" -> library.history()
                "historyWrite" -> library.history(input.getJSONObject("projection"))
                "stageDelete" -> {
                    require(connections.gateway?.fingerprint != input.getString("fingerprint"))
                    library.delete()
                    stores.values.remove(library)
                    true
                }
                "stageCommit" -> library.commit(input)
                "stageDownload" -> {
                    val peer = connections.gateway ?: throw Problem("offline", "请先连接电脑。")
                    require(peer.server == input.getString("serverId") && peer.fingerprint == input.getString("fingerprint"))
                    val files = input.getJSONArray("files")
                    require(files.length() in 1..64)
                    for (i in 0 until files.length()) {
                        val item = files.getJSONObject(i)
                        val url = item.getString("url")
                        val path = url.removePrefix(APP_ORIGIN + transport.prefix)
                        require(url == APP_ORIGIN + transport.prefix + path &&
                            Regex("/api/v1/assets/[A-Za-z0-9_-]{32}(/.*)?").matches(path))
                        val target = (peer.origin + path).toHttpUrl()
                        require(target.encodedPath == path && target.query == null && target.fragment == null)
                        library.save(item) { out ->
                            if (connections.gateway !== peer) throw Problem("offline", "连接已变化。")
                            peer.downloads.newCall(Request.Builder().url(target).build()).execute().use {
                                if (!it.isSuccessful || connections.gateway !== peer)
                                    throw Problem("offline", "文件下载中断，重新连接后可继续。")
                                out(it.body!!.byteStream())
                            }
                        }
                    }
                    true
                }
                else -> error("无效的存储操作")
            }
        } catch (e: IOException) {
            throw Problem("storage", "下载中断或本机空间不足，请检查网络与存储空间后重试。")
        }
    }

    fun close() = stores.values.forEach { it.close() }

    private class Library(val dir: File, val url: String) {
        private val db: SQLiteDatabase
        private val locks = Array(16) { Any() }
        private val checked = ConcurrentHashMap<String, Long>()
        init {
            dir.mkdirs()
            db = SQLiteDatabase.openOrCreateDatabase(File(dir, "index.db"), null)
            if (db.version > 2) {
                db.close()
                throw Problem("version", "本机数据由更高版本创建，请更新手机客户端后打开。")
            }
            db.beginTransaction()
            try {
                if (db.version == 0) db.execSQL("CREATE TABLE IF NOT EXISTS stage (part INTEGER PRIMARY KEY, payload BLOB NOT NULL)")
                if (db.version < 2) db.execSQL("CREATE TABLE IF NOT EXISTS history (part INTEGER PRIMARY KEY, payload BLOB NOT NULL)")
                db.version = 2
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
            dir.listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() }
        }

        fun file(digest: String): File {
            require(hashPattern.matches(digest))
            return File(dir, digest)
        }

        private fun valid(file: File): Boolean {
            if (!file.isFile || file.length() <= 0) return false
            if (checked[file.name] == file.lastModified()) return true
            val sha = MessageDigest.getInstance("SHA-256")
            file.inputStream().buffered().use { stream ->
                val buffer = ByteArray(65536)
                while (true) {
                    val n = stream.read(buffer)
                    if (n < 0) break
                    sha.update(buffer, 0, n)
                }
            }
            if (sha.digest().hex() != file.name) return false
            checked[file.name] = file.lastModified()
            return true
        }

        private fun load(table: String): JSONObject {
            val output = java.io.ByteArrayOutputStream()
            db.rawQuery("SELECT payload FROM $table ORDER BY part", null).use { cursor ->
                while (cursor.moveToNext()) output.write(cursor.getBlob(0))
            }
            return if (output.size() > 0) JSONObject(output.toString("UTF-8")) else JSONObject()
        }
        @Synchronized fun history(value: JSONObject? = null): Any {
            if (value == null) return load("history")
            write("history", value)
            return true
        }
        @Synchronized fun usage() = dir.listFiles().orEmpty().sumOf { it.length() }
        @Synchronized fun open(): JSONObject {
            val files = JSONObject()
            for (item in dir.listFiles().orEmpty()) {
                if (hashPattern.matches(item.name) && valid(item)) files.put(item.name, item.length())
            }
            return obj("state" to load("stage"), "base" to url, "files" to files, "free" to dir.usableSpace,
                "used" to usage())
        }

        // 在线首帧和离线补齐可能同时需要同一个纹理。按摘要分锁，避免重复拉取。
        fun save(item: JSONObject, download: ((java.io.InputStream) -> Unit) -> Unit) {
            val digest = item.getString("digest")
            val target = file(digest)
            val size = item.getLong("size")
            require(size > 0)
            synchronized(locks[digest[0].digitToInt(16)]) {
                if (target.length() == size && valid(target)) return
                if (dir.usableSpace < size + 8_388_608L) throw Problem("space", "本机空间不足，请清理后重试。")
                val tmp = File.createTempFile("download", ".part", dir)
                try {
                    val sha = MessageDigest.getInstance("SHA-256")
                    var total = 0L
                    tmp.outputStream().use { output ->
                        download { stream ->
                            val buffer = ByteArray(65536)
                            while (true) {
                                val n = stream.read(buffer)
                                if (n < 0) break
                                total += n
                                if (total > size) throw Problem("size", "文件大小已变化，请刷新后重试。")
                                sha.update(buffer, 0, n)
                                output.write(buffer, 0, n)
                            }
                        }
                        output.fd.sync()
                    }
                    if (total != size || sha.digest().hex() != digest)
                        throw Problem("digest", "文件校验失败，请重新下载。")
                    synchronized(this) {
                        if (!tmp.renameTo(target)) throw IOException()
                        checked[digest] = target.lastModified()
                    }
                } finally { tmp.delete() }
            }
        }

        // 数据库只记录离线展示信息。分块避开 CursorWindow 单行限制，提交完成前不删旧文件。
        @Synchronized fun commit(input: JSONObject): Boolean {
            val keep = input.getJSONObject("keep")
            for (key in keep.keys()) {
                val target = file(key)
                if (target.length() != keep.getLong(key) || !valid(target))
                    throw Problem("missing", "部分文件缺失，已保留上次舞台，请重试。")
            }
            // 完整下载的保留范围和已核验的文件引用必须一起生效。
            write("stage", input.getJSONObject("state"), input.optJSONObject("projection"))
            if (input.optBoolean("prune")) prune(keep)
            return true
        }
        private fun write(table: String, value: JSONObject, projection: JSONObject? = null) {
            db.beginTransaction()
            try {
                replaceRows(table, value)
                if (projection != null) replaceRows("history", projection)
                db.setTransactionSuccessful()
            } finally { db.endTransaction() }
        }
        private fun replaceRows(table: String, value: JSONObject) {
            val bytes = value.toString().toByteArray()
            db.delete(table, null, null)
            for (offset in bytes.indices step 262144) {
                val part = bytes.copyOfRange(offset, minOf(bytes.size, offset + 262144))
                db.execSQL("INSERT INTO $table VALUES (?,?)", arrayOf(offset, part))
            }
        }
        private fun prune(keep: JSONObject) {
                for (item in dir.listFiles().orEmpty()) {
                    if (hashPattern.matches(item.name) && !keep.has(item.name)) {
                        item.delete()
                        checked.remove(item.name)
                    }
                }
        }
        @Synchronized fun delete() {
            close()
            if (!dir.deleteRecursively()) throw IOException()
        }
        @Synchronized fun close() = db.close()
    }
}
