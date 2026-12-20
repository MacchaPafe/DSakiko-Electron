package org.dsakiko.android

import android.graphics.ImageDecoder
import android.net.Uri
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.google.zxing.BinaryBitmap
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors

internal class Scanner(private val activity: ComponentActivity, private val container: FrameLayout) {
    private val worker = Executors.newSingleThreadExecutor()
    private var done: ((String?) -> Unit)? = null
    private var preview: FrameLayout? = null
    private var provider: ProcessCameraProvider? = null
    private var candidate = false
    private val image = activity.registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri == null) finish(null) else worker.execute {
            val value = runCatching { decodePhoto(uri) }.getOrNull()
            activity.runOnUiThread { finish(value ?: "") }
        }
    }
    private val camera = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) startCamera() else backup()
    }

    fun scan(photo: Boolean, candidate: Boolean, result: (String?) -> Unit) {
        check(done == null)
        this.candidate = candidate
        done = result
        if (photo) return image.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        camera.launch(android.Manifest.permission.CAMERA)
    }

    private fun backup() {
        val result = done ?: return
        if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) != 0)
            return finish("")
        // 只使用已经就绪的模块，不等待网络下载。
        val scanner = GmsBarcodeScanning.getClient(activity)
        var timedOut = false
        val timeout = Runnable {
            timedOut = true
            if (done === result) finish("")
        }
        container.postDelayed(timeout, 1800)
        ModuleInstall.getClient(activity).areModulesAvailable(scanner).addOnCompleteListener { task ->
            if (done !== result || timedOut) return@addOnCompleteListener
            container.removeCallbacks(timeout)
            if (!task.isSuccessful || !task.result.areModulesAvailable()) finish("")
            else scanner.startScan().addOnSuccessListener { finish(it.rawValue) }
                .addOnCanceledListener { finish(null) }.addOnFailureListener { finish("") }
        }
    }

    private fun decode(source: LuminanceSource) =
        QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text

    private fun decodePhoto(uri: Uri): String {
        require(uri.scheme == "content")
        val source = ImageDecoder.createSource(activity.contentResolver, uri)
        val bitmap = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSampleSize(maxOf(1, maxOf(info.size.width, info.size.height) / 1800))
        }
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        bitmap.recycle()
        return decode(RGBLuminanceSource(w, h, pixels))
    }

    private fun startCamera() {
        val layer = FrameLayout(activity)
        val surface = PreviewView(activity)
        layer.addView(surface)
        val overlay = ScanOverlay(activity, candidate, { finish(null) }, {
            stopPreview()
            image.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        })
        layer.addView(overlay)
        container.addView(layer)
        overlay.requestApplyInsets()
        preview = layer
        val future = ProcessCameraProvider.getInstance(activity)
        future.addListener({
            if (preview !== layer) return@addListener
            runCatching {
                val owner = future.get()
                provider = owner
                val feed = androidx.camera.core.Preview.Builder().build()
                feed.setSurfaceProvider(surface.surfaceProvider)
                val reader = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                reader.setAnalyzer(worker) { frame ->
                    try {
                        val y = frame.planes[0]
                        val bytes = ByteArray(y.buffer.remaining())
                        y.buffer.get(bytes)
                        val luminance = PlanarYUVLuminanceSource(bytes, y.rowStride, frame.height,
                            0, 0, frame.width, frame.height, false)
                        val value = runCatching { decode(luminance) }.getOrNull()
                        if (value != null) activity.runOnUiThread {
                            if (preview !== layer || !layer.isEnabled) return@runOnUiThread
                            layer.isEnabled = false
                            owner.unbindAll()
                            overlay.animate().scaleX(.96f).scaleY(.96f).alpha(0f).setDuration(145)
                                .withEndAction { if (preview === layer) finish(value) }.start()
                        }
                    } finally { frame.close() }
                }
                val lens = if (owner.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA))
                    CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
                owner.bindToLifecycle(activity, lens, feed, reader)
            }.onFailure { stopPreview(); backup() }
        }, activity.mainExecutor)
    }

    private fun stopPreview() {
        provider?.unbindAll()
        provider = null
        preview?.let { container.removeView(it) }
        preview = null
    }

    private fun finish(result: String?) {
        stopPreview()
        val callback = done
        done = null
        callback?.invoke(result)
    }

    fun back(): Boolean {
        if (preview == null) return false
        finish(null)
        return true
    }

    fun close() {
        done = null
        finish(null)
        worker.shutdownNow()
    }
}
