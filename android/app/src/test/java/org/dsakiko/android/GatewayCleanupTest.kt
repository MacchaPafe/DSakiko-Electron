package org.dsakiko.android

import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class GatewayCleanupTest {
    @Test fun cancelsInFlightCallsOffTheClosingThread() {
        val started = CountDownLatch(1)
        val cancelled = CompletableFuture<Thread>()
        val client = OkHttpClient.Builder()
            .eventListener(object : EventListener() {
                override fun canceled(call: Call) {
                    cancelled.complete(Thread.currentThread())
                }
            })
            .addInterceptor {
                // 在发起网络访问前挂起，模拟界面销毁时尚未结束的请求。
                started.countDown()
                cancelled.get(5, TimeUnit.SECONDS)
                throw IOException("cancelled")
            }.build()
        val call = client.newCall(Request.Builder().url("https://example.invalid/").build())
        val request = thread {
            try { call.execute().close() } catch (_: IOException) { }
        }
        try {
            assertTrue(started.await(5, TimeUnit.SECONDS))
            closeGatewayClient(client)
            assertNotSame(Thread.currentThread(), cancelled.get(5, TimeUnit.SECONDS))
            assertTrue(call.isCanceled())
        } finally {
            call.cancel()
            request.join(5000)
        }
    }
}
