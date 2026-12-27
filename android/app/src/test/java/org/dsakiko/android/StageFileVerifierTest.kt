package org.dsakiko.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.security.MessageDigest

class StageFileVerifierTest {
    @get:Rule val temp = TemporaryFolder()
    private val verifier = StageFileVerifier()

    // 与旧版摘要文件名和配对目录的编码规则对照，覆盖带前导零及高位为 1 的字节。
    private fun legacyHex(data: ByteArray) = data.joinToString("") { "%02x".format(it) }

    private fun fixture(bytes: ByteArray) =
        temp.newFile(legacyHex(MessageDigest.getInstance("SHA-256").digest(bytes))).apply { writeBytes(bytes) }

    @Test fun preservesDigestNames() {
        val bytes = ByteArray(256) { it.toByte() }
        assertEquals(legacyHex(bytes), bytes.toHexString())
    }

    @Test fun reusesBatchAcrossShortReadsAndCorruption() {
        val batch = verifier.Batch()
        val first = fixture(ByteArray(65537) { it.toByte() })
        val damaged = fixture(byteArrayOf(1, 2, 3))
        damaged.writeBytes(byteArrayOf(3, 2, 1))
        val last = fixture(byteArrayOf(4))
        assertTrue(batch.valid(first, first.length()))
        assertFalse(batch.valid(damaged, damaged.length()))
        assertTrue(batch.valid(last, last.length()))
        assertFalse(batch.valid(fixture(byteArrayOf()), 0))
    }

    @Test fun rejectsChangesToSizeOrModificationTime() {
        val file = fixture(byteArrayOf(1, 2, 3))
        val original = file.lastModified()
        assertTrue(verifier.Batch().valid(file, file.length()))
        file.appendBytes(byteArrayOf(4))
        assertTrue(file.setLastModified(original))
        assertFalse(verifier.Batch().valid(file, file.length()))
        file.writeBytes(byteArrayOf(4, 5, 6))
        assertTrue(file.setLastModified(original + 5000))
        assertFalse(verifier.Batch().valid(file, file.length()))
    }

    @Test fun forgetsVerifiedDownloadsWhenPruned() {
        val file = fixture(byteArrayOf(4, 5, 6))
        val modified = file.lastModified()
        verifier.published(file, file.length())
        assertTrue(verifier.Batch().valid(file, file.length()))
        verifier.forget(file.name)
        assertTrue(file.delete())
        assertFalse(verifier.Batch().valid(file, file.length()))
        file.writeBytes(byteArrayOf(6, 5, 4))
        assertTrue(file.setLastModified(modified))
        assertFalse(verifier.Batch().valid(file, file.length()))
    }
}
