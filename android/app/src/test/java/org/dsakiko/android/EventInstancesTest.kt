package org.dsakiko.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class EventInstancesTest {
    @Test fun reservesOneDurableNumberPerInstance() {
        val writes = mutableListOf<Long>()
        val first = EventInstances.reserve(0) { writes.add(it) }
        assertEquals(1L, first)
        assertEquals(2L, EventInstances.reserve(writes.last()) { writes.add(it) })
        assertEquals(listOf(1L, 2L), writes)
    }

    @Test fun neverPublishesFailedOrUnsafeNumbers() {
        assertThrows(Problem::class.java) { EventInstances.reserve(4) { false } }
        for (invalid in listOf(-1L, 9007199254740991L, Long.MAX_VALUE))
            assertThrows(Problem::class.java) { EventInstances.reserve(invalid) { error("unexpected write") } }
    }
}
