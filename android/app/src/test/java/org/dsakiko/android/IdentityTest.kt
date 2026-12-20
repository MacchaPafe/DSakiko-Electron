package org.dsakiko.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class IdentityTest {
    @Test fun recentAddressesPreferLastSuccessAndBoundHistory() {
        org.junit.Assert.assertEquals(listOf("b","a","c"), recentAddresses("b", listOf("a","b","c","d")))
        org.junit.Assert.assertEquals(listOf("a"), recentAddresses("a", emptyList()))
    }

    @Test fun normalizesSignPaddingAndShortComponents() {
        val high = ByteArray(48) { 0x80.toByte() }
        val der = byteArrayOf(48, 54, 2, 49, 0) + high + byteArrayOf(2, 1, 7)
        assertArrayEquals(high + ByteArray(47) + byteArrayOf(7), rawSignature(der))
    }

    @Test fun rejectsIncompleteOrNegativeComponents() {
        for (bad in listOf(byteArrayOf(48, 6, 2, 4, 7, 8, 9, 10), byteArrayOf(48, 6, 2, 1, -1, 2, 1, 1))) {
            assertThrows(IllegalArgumentException::class.java) { rawSignature(bad) }
        }
    }
}
