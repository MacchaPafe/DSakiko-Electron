package org.dsakiko.android

import java.io.File
import java.net.InetAddress
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class RoutePolicyTest {
    private val lan = InetAddress.getByName("192.168.0.1")
    private val other = InetAddress.getByName("100.80.213.24")
    private fun slot(rank: Priority, name: String = rank.name) =
        AddressSlot(name, rank == Priority.FIRST, rank, null)

    @Test fun rankUsesRouteAndEnvironmentWithoutVpnProductRules() {
        assertEquals(Priority.LAST, priorityOf(lan, false, false, false))
        assertEquals(Priority.NORMAL, priorityOf(lan, false, true, false))
        assertEquals(Priority.FIRST, priorityOf(lan, false, false, true))
        assertEquals(Priority.FIRST, priorityOf(lan, true, false, false))
        assertEquals(Priority.NORMAL, priorityOf(other, false, false, false))
    }

    @Test fun cooldownIsIndependentAndDoesNotHideOnlyRoute() {
        val a = slot(Priority.FIRST)
        val b = slot(Priority.NORMAL)
        val c = slot(Priority.LAST)
        val slots = listOf(c, b, a)
        assertSame(a, nextSlot(slots, emptySet(), 0))
        assertSame(b, nextSlot(slots, setOf(a.origin), 0))
        assertNull(nextSlot(slots, setOf(a.origin, b.origin), 0))
        assertSame(c, nextSlot(listOf(c), emptySet(), 0))
        a.failed(100, 0, Problem("offline", ""))
        b.failed(100, 0, Problem("offline", ""))
        assertSame(c, nextSlot(slots, emptySet(), 101))
        assertSame(a, nextSlot(slots, emptySet(), 400))
        assertEquals(0, c.failures)
        a.reset()
        assertEquals(0L, a.due)
    }

    @Test fun elapsedOfflineCapsJitterAndOverflow() {
        assertEquals(250L, retryDelay(Priority.FIRST, 1, 0, 100))
        assertEquals(500L, retryDelay(Priority.NORMAL, 1, 0, 100))
        assertEquals(4000L, retryDelay(Priority.LAST, 1, 0, 110))
        assertEquals(10000L, retryDelay(Priority.NORMAL, 5000, 119999))
        assertEquals(30000L, retryDelay(Priority.NORMAL, 5000, 120000))
    }

    @Test fun identityFailureDoesNotReenterNormalRetry() {
        val a = slot(Priority.FIRST)
        a.failed(0, 0, Problem("identity", ""))
        assertNull(nextSlot(listOf(a), emptySet(), Long.MAX_VALUE))
    }

    @Test fun rotatesOnlyThreeFiles() {
        val root = Files.createTempDirectory("route-log").toFile()
        val journal = ConnectionJournal(root)
        try {
            repeat(5) { journal.append(it.toString() + "a".repeat(600000)) }
            assertEquals(3, root.listFiles()!!.size)
            assertEquals('4', File(root, "connection.log").readText().first())
            assertEquals('2', File(root, "connection.2.log").readText().first())
        } finally {
            journal.close()
            root.deleteRecursively()
        }
    }
}
