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

    private val sources = linkedMapOf("CDN" to "cdn", "GitHub" to "github")

    @Test fun emptyChannelRequiresAllIndexesToBeMissing() {
        val empty = checkUpdateSources<String>(sources, { false }) { _, status ->
            status(404)
            error("missing")
        }
        assertEquals(true, empty.emptyChannel)
        assertEquals(null, empty.problem)
        assertEquals(listOf(404, 404), empty.attempts.map { it.httpCode })
        for (failed in sources.values) {
            val partial = checkUpdateSources<String>(sources, { false }) { source, status ->
                if (source == failed) throw java.net.SocketTimeoutException()
                status(404)
                error("missing")
            }
            assertEquals(false, partial.emptyChannel)
            assertEquals("暂未发现更新，部分更新源无法连接。", partial.problem)
            val timeout = partial.attempts.single { it.outcome == IndexOutcome.TIMEOUT }
            assertEquals(null, timeout.httpCode)
            assertEquals(true, timeout.elapsedMs >= 0)
        }
    }

    @Test fun verifiedResultStopsFallbackAndKeepsPreviousFailures() {
        val first = checkUpdateSources(sources, { false }) { url, status ->
            status(200)
            url
        }
        assertEquals("cdn", first.value)
        assertEquals(1, first.attempts.size)
        val fallback = checkUpdateSources(sources, { false }) { url, status ->
            if (url == "cdn") {
                status(403)
                error("denied")
            }
            status(200)
            url
        }
        assertEquals("github", fallback.value)
        assertEquals(null, fallback.problem)
        assertEquals(listOf("CDN", "GitHub"), fallback.attempts.map { it.source })
        assertEquals(listOf(403, 200), fallback.attempts.map { it.httpCode })
    }

    @Test fun networkAndInvalidIndexAreNotEmptyChannels() {
        val network = checkUpdateSources<String>(sources, { false }) { url, _ ->
            if (url == "cdn") throw java.net.UnknownHostException()
            throw java.net.ConnectException()
        }
        assertEquals("检查更新失败，请检查网络连接。", network.problem)
        assertEquals(listOf(IndexOutcome.DNS, IndexOutcome.CONNECT), network.attempts.map { it.outcome })
        val server = checkUpdateSources<String>(sources, { false }) { _, status ->
            status(503)
            error("server")
        }
        assertEquals("检查更新失败，更新源暂不可用，请稍后重试。", server.problem)
        for (failure in listOf(InvalidIndexSignature(), IllegalArgumentException())) {
            val invalid = checkUpdateSources<String>(sources, { false }) { url, status ->
                if (url == "cdn") {
                    status(200)
                    throw failure
                }
                status(404)
                error("missing")
            }
            assertEquals("更新信息校验失败，已停止更新。", invalid.problem)
            assertEquals(false, invalid.emptyChannel)
            assertEquals(200, invalid.attempts.first().httpCode)
        }
    }

    @Test fun cancellationDoesNotTryAnotherSource() {
        var calls = 0
        val cancelled = assertThrows(Problem::class.java) {
            checkUpdateSources<String>(sources, { calls > 0 }) { _, _ ->
                calls++
                throw java.io.IOException()
            }
        }
        assertEquals(1, calls)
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
        val invalid = checkUpdateSources<Unit>(mapOf("CDN" to "cdn"), { false }) { _, status ->
            status(200)
            UpdateProof.verify(publicKey, "different".toByteArray(), signature)
        }
        assertEquals(IndexOutcome.SIGNATURE, invalid.attempts.single().outcome)
        assertEquals("更新信息校验失败，已停止更新。", invalid.problem)
    }
}
