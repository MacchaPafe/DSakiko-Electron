package org.dsakiko.android

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Process
import android.net.Uri
import android.webkit.*
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import java.io.File

// 选择结果只交回发起操作的包内页面，不接收 JS 传入的文件路径或任意 Intent。
internal class PageMedia(private val activity: ComponentActivity) : WebChromeClient() {
    private var chooser: ValueCallback<Array<Uri>>? = null
    private var audio: PermissionRequest? = null
    private var capture: Uri? = null
    private var options: AlertDialog? = null
    private val shots = File(activity.cacheDir, "camera")
    private val one = activity.registerForActivityResult(ActivityResultContracts.OpenDocument()) { finish(listOfNotNull(it)) }
    private val many = activity.registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { finish(it) }
    private val photo = activity.registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { finish(listOfNotNull(it)) }
    private val photos = activity.registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { finish(it) }
    private val camera = activity.registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        finish(if (ok) listOfNotNull(capture) else emptyList(), true)
    }
    private val cameraPermission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (chooser != null && !ok) android.widget.Toast.makeText(activity,
            "拍照需要相机权限，也可以选择已有照片。", android.widget.Toast.LENGTH_SHORT).show()
        if (chooser != null && ok) runCatching {
            shots.mkdirs()
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".camera",
                File.createTempFile("photo-", ".jpg", shots))
            capture = uri
            camera.launch(uri)
        }.onFailure { finish(emptyList()) }
        else finish(emptyList())
    }
    private val microphone = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val request = audio ?: return@registerForActivityResult
        audio = null
        if (ok && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        else request.deny()
    }

    init {
        shots.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86400000 }?.forEach { it.delete() }
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        if (request.origin.toString().trimEnd('/') != APP_ORIGIN || audio != null ||
            !request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) ||
            !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            request.deny()
            return
        }
        audio = request
        microphone.launch(Manifest.permission.RECORD_AUDIO)
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        if (audio === request) audio = null
    }

    private fun finish(items: List<Uri>, taken: Boolean = false) {
        val callback = chooser
        chooser = null
        capture = null
        // 系统文档或照片选择器返回临时读取授权，拒绝其它应用伪造的本机私有地址。
        val safe = items.filter {
            it.scheme == "content" && (taken || (it.authority != activity.packageName + ".camera" &&
                activity.checkUriPermission(it, Process.myPid(), Process.myUid(),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED))
        }
        callback?.onReceiveValue(if (safe.isEmpty()) null else safe.toTypedArray())
    }

    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        if (view.url != "$APP_ORIGIN/index.html" || chooser != null) return false
        chooser = callback
        val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
        val types = params.acceptTypes.flatMap { it.split(',') }.mapNotNull {
            val type = it.trim()
            if ('/' in type) type else MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.removePrefix("."))
        }.ifEmpty { listOf("*/*") }.toTypedArray()
        fun documents() {
            if (multiple) many.launch(types) else one.launch(types)
        }
        if (types.none { it.startsWith("image/") || it == "*/*" }) {
            runCatching { documents() }.onFailure { finish(emptyList()) }
            return true
        }
        options = AlertDialog.Builder(activity).setTitle("选择附件")
            .setItems(arrayOf("选择照片", "拍照", "浏览文件")) { _, index ->
                runCatching {
                    when (index) {
                        0 -> {
                            val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                            if (multiple) photos.launch(request) else photo.launch(request)
                        }
                        1 -> cameraPermission.launch(Manifest.permission.CAMERA)
                        else -> documents()
                    }
                }.onFailure { finish(emptyList()) }
            }.setOnCancelListener { finish(emptyList()) }.show()
        return true
    }

    fun reset() {
        options?.dismiss()
        options = null
        finish(emptyList())
        audio?.deny()
        audio = null
    }
}
