package org.dsakiko.android

import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** 每个电脑分区独立缓存校验结果，只在当前资源库实例内复用。 */
internal class StageFileVerifier {
    private data class Stamp(val size: Long, val modified: Long)
    private val checked = ConcurrentHashMap<String, Stamp>()

    // 一次扫描共享读缓冲区和摘要计算器。并发的下载和提交各用自己的批次。
    inner class Batch {
        private val buffer by lazy(LazyThreadSafetyMode.NONE) { ByteArray(65536) }
        private val sha by lazy(LazyThreadSafetyMode.NONE) { MessageDigest.getInstance("SHA-256") }

        fun valid(file: File, size: Long): Boolean {
            if (size <= 0 || !file.isFile) return false
            val stamp = Stamp(size, file.lastModified())
            if (checked[file.name] == stamp) return true
            sha.reset()
            file.inputStream().use { stream ->
                while (true) {
                    val n = stream.read(buffer)
                    if (n < 0) break
                    sha.update(buffer, 0, n)
                }
            }
            if (sha.digest().toHexString() != file.name) return false
            if (file.length() != size || file.lastModified() != stamp.modified) return false
            checked[file.name] = stamp
            return true
        }
    }

    fun published(file: File, size: Long) {
        checked[file.name] = Stamp(size, file.lastModified())
    }

    fun forget(digest: String) {
        checked.remove(digest)
    }
}
