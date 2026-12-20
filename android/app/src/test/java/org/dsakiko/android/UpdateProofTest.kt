package org.dsakiko.android

import org.junit.Assert.assertThrows
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64

class UpdateProofTest {
    @Test fun scannedCandidateAcceptsBetaWithoutChangingStableChannel() {
        for (channel in listOf("candidate", "beta", "stable")) {
            UpdateProof.checkVersion(channel, "0.2.0")
            assertThrows(IllegalArgumentException::class.java) {
                UpdateProof.checkVersion(channel, "0.2.0-beta")
            }
        }
        UpdateProof.checkVersion("candidate", "0.2.0-beta.1")
        UpdateProof.checkVersion("beta", "0.2.0-beta.1")
        assertThrows(IllegalArgumentException::class.java) {
            UpdateProof.checkVersion("stable", "0.2.0-beta.1")
        }
        assertThrows(IllegalArgumentException::class.java) {
            UpdateProof.checkVersion("unknown", "0.2.0")
        }
    }

    @Test fun candidateIsBoundToOneSignedAttemptAndExpires() {
        val id = "123456789-2"
        assertEquals("candidates/$id", UpdateProof.candidatePath(id))
        for (invalid in listOf("", "1-0", "../1-1", "https://example.com/1-2", "1-1\n")) {
            assertThrows(Problem::class.java) { UpdateProof.candidatePath(invalid) }
        }
        val now = System.currentTimeMillis()
        UpdateProof.checkCandidate(id, id, now, now)
        assertThrows(IllegalArgumentException::class.java) {
            UpdateProof.checkCandidate(id, "123456789-1", now, now)
        }
        assertThrows(IllegalArgumentException::class.java) {
            UpdateProof.checkCandidate(id, id, now - 30L * 86400000, now)
        }
    }

    @Test fun emptyChannelRequiresBothIndexesToBeMissing() {
        val sources = listOf("cdn", "github")
        assertThrows(MissingUpdateIndex::class.java) {
            fromUpdateSources(sources, { false }) { throw MissingUpdateIndex() }
        }
        assertEquals("github", fromUpdateSources(sources, { false }) {
            if (it == "cdn") throw MissingUpdateIndex()
            it
        })
        for (failed in sources) {
            val problem = assertThrows(Problem::class.java) {
                fromUpdateSources(sources, { false }) {
                    if (it == failed) error("校验失败")
                    throw MissingUpdateIndex()
                }
            }
            assertEquals("update", problem.code)
        }
        val cancelled = assertThrows(Problem::class.java) {
            fromUpdateSources(sources, { true }) { throw MissingUpdateIndex() }
        }
        assertEquals("cancelled", cancelled.code)
    }

    @Test fun rejectsBrokenPackageAndTruncation() {
        val file = File.createTempFile("test", ".apk")
        val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        try {
            file.writeText("abc")
            UpdateProof.checkFile(file, 3, hash)
            file.writeText("abd")
            assertThrows(IllegalArgumentException::class.java) { UpdateProof.checkFile(file, 3, hash) }
            file.writeText("ab")
            assertThrows(IllegalArgumentException::class.java) { UpdateProof.checkFile(file, 3, hash) }
        } finally { file.delete() }
    }

    @Test fun signedBytesMustMatch() {
        val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val publicKey = Base64.getEncoder().encodeToString(pair.public.encoded)
        val data = "index".toByteArray()
        val signature = Signature.getInstance("SHA256withRSA").run {
            initSign(pair.private)
            update(data)
            Base64.getEncoder().encodeToString(sign())
        }
        UpdateProof.verify(publicKey, data, signature)
        assertThrows(IllegalArgumentException::class.java) {
            UpdateProof.verify(publicKey, "different".toByteArray(), signature)
        }
    }
}
