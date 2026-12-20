package org.dsakiko.android

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.FileProvider
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.TimeUnit

internal object UpdateProof {
    private val idPattern = Regex("[1-9][0-9]{0,19}-[1-9][0-9]{0,9}")

    fun candidatePath(id: String): String {
        if (!idPattern.matches(id)) throw Problem("candidate", "请扫描 Android 构建摘要中的候选二维码。")
        return "candidates/$id"
    }

    fun checkCandidate(requested: String, signed: String, createdAt: Long, now: Long) {
        require(signed == requested)
        require(createdAt > 0 && createdAt <= now + TimeUnit.MINUTES.toMillis(5))
        require(now - createdAt < TimeUnit.DAYS.toMillis(30))
    }

    // 扫码候选可用于验收 Beta 和正式版，只有稳定渠道应排除预发布版本。
    fun checkVersion(channel: String, version: String) {
        require(version.matches(Regex("[0-9]+[.][0-9]+[.][0-9]+(-beta[.][0-9]+)?")))
        require(channel == "beta" || channel == "candidate" || (channel == "stable" && !version.contains('-')))
    }

    fun verify(key: String, payload: ByteArray, signature: String) {
        val publicKey = KeyFactory.getInstance("RSA").generatePublic(
            X509EncodedKeySpec(Base64.getDecoder().decode(key)))
        val verifier = Signature.getInstance("SHA256withRSA")
        verifier.initVerify(publicKey)
        verifier.update(payload)
        val valid = try {
            verifier.verify(Base64.getDecoder().decode(signature))
        } catch (_: java.security.SignatureException) {
            false
        } catch (_: IllegalArgumentException) {
            false
        }
        if (!valid) throw InvalidIndexSignature()
    }

    fun checkFile(file: File, size: Long, hash: String) {
        require(file.length() == size)
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { stream ->
            val buffer = ByteArray(65536)
            while (true) {
                val n = stream.read(buffer)
                if (n < 0) break
                sha.update(buffer, 0, n)
            }
        }
        require(hash == sha.digest().joinToString("") { "%02x".format(it) })
    }
}

/** 只接受签名索引指定的版本和摘要。页面不能指定网络地址、文件或安装目标。 */
internal class PackageUpdates(private val activity: Activity) {
    private val http = OkHttpClient.Builder().connectTimeout(6, TimeUnit.SECONDS)
        .followSslRedirects(false).readTimeout(20, TimeUnit.SECONDS).build()
    private val repo = "MacchaPafe/DSakiko-Electron"
    private val cdn = "https://updates.dsakiko.com/android"
    private val dir = File(activity.cacheDir, "updates")
    private val apk = File(dir, "candidate.apk")
    private var candidate: JSONObject? = null
    @Volatile private var call: Call? = null
    @Volatile private var cancelled = false
    fun cancel() {
        cancelled = true
        call?.cancel()
    }

    private fun <T> get(url: String, onStatus: (Int) -> Unit = {}, read: (InputStream) -> T): T {
        val task = http.newCall(Request.Builder().url(url).header("Cache-Control","no-cache").build())
        call = task
        check(!cancelled)
        return task.execute().use { response ->
            onStatus(response.code)
            check(response.isSuccessful)
            read(requireNotNull(response.body).byteStream())
        }
    }

    private fun checkIndex(channel: String, id: String): JSONObject {
        candidate = null
        val testing = channel == "candidate"
        require(testing || channel == "stable" || channel == "beta")
        val github = "https://raw.githubusercontent.com/$repo/refs/heads/update-index/android"
        val sources = if (testing) mapOf("CDN" to "$cdn/${UpdateProof.candidatePath(id)}")
            else linkedMapOf("CDN" to "$cdn/$channel", "GitHub" to "$github/$channel")
        val report = checkUpdateSources(sources, { cancelled }) { base, onStatus ->
            get("$base/index.json", onStatus) { input ->
                val bytes = ByteArray(128 * 1024)
                var size = 0
                while (size < bytes.size) {
                    val n = input.read(bytes, size, bytes.size - size)
                    if (n < 0) break
                    size += n
                }
                require(size < bytes.size)
                val wrapper = JSONObject(String(bytes, 0, size, Charsets.UTF_8))
                val payload = Base64.getDecoder().decode(wrapper.getString("payload"))
                UpdateProof.verify(BuildConfig.INDEX_KEY, payload, wrapper.getString("signature"))
                JSONObject(String(payload, Charsets.UTF_8)).also {
                    require(it.getInt("schema") == 1 && it.getString("package") == activity.packageName)
                    require(it.getString("channel") == channel)
                    if (testing) UpdateProof.checkCandidate(id, it.getString("candidateId"),
                        it.getLong("createdAt"), System.currentTimeMillis())
                    UpdateProof.checkVersion(channel, it.getString("versionName"))
                    require(it.getLong("versionCode") in 1..2100000000L)
                    require(it.getLong("size") in 1..536870912L)
                    require(it.getString("sha256").matches(Regex("[0-9a-f]{64}")))
                }
            }
        }
        val data = report.value?.takeIf { it.getLong("versionCode") > BuildConfig.VERSION_CODE }
        candidate = data
        val details = JSONArray()
        for (attempt in report.attempts) {
            details.put(obj(
                "source" to attempt.source, "httpCode" to attempt.httpCode,
                "elapsedMs" to attempt.elapsedMs, "reason" to attempt.outcome.description
            ))
        }
        return (data ?: obj()).put("available", data != null)
            .put("emptyChannel", report.emptyChannel)
            .put("checkProblem", report.problem)
            .put("attempts", details)
    }

    @Suppress("DEPRECATION")
    private fun validate(file: File, data: JSONObject) {
        UpdateProof.checkFile(file, data.getLong("size"), data.getString("sha256"))
        val pm = activity.packageManager
        val flag = PackageManager.GET_SIGNING_CERTIFICATES
        val archive = requireNotNull(pm.getPackageArchiveInfo(file.path,flag))
        require(archive.packageName == activity.packageName)
        require(archive.longVersionCode == data.getLong("versionCode") && archive.versionName == data.getString("versionName"))
        val installed = pm.getPackageInfo(activity.packageName,flag)
        require(archive.longVersionCode > installed.longVersionCode)
        val signers = requireNotNull(installed.signingInfo).apkContentsSigners.toSet()
        require(signers.isNotEmpty() && signers == requireNotNull(archive.signingInfo).apkContentsSigners.toSet())
    }

    private fun download(data: JSONObject): Boolean {
        val version = data.getString("versionName")
        val name = "DSakiko-$version.apk"
        val channel = data.getString("channel")
        val sources = if (channel == "candidate") {
            val path = UpdateProof.candidatePath(data.getString("candidateId"))
            listOf("$cdn/$path/$name")
        } else listOf("$cdn/$channel/$version/$name",
            "https://github.com/$repo/releases/download/android-v$version/$name")
        dir.mkdirs()
        val part = File(dir,"partial.apk")
        try {
            for (url in sources) try {
                get(url) { input ->
                    part.outputStream().use { out ->
                        val buffer = ByteArray(65536)
                        var size = 0L
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            size += n
                            require(size <= data.getLong("size") && !cancelled)
                            out.write(buffer,0,n)
                        }
                    }
                }
                validate(part,data)
                check(!cancelled && part.renameTo(apk))
                return true
            } catch (_: Exception) {
                if (cancelled) throw Problem("cancelled", "已取消下载。")
            }
            throw Problem("update", "安装包下载失败或文件校验未通过，当前版本未受影响，请稍后重试。")
        } finally { part.delete() }
    }

    @Synchronized fun export(hash: String, output: OutputStream) {
        val data = requireNotNull(candidate)
        require(data.getString("sha256") == hash)
        validate(apk, data)
        apk.inputStream().use { it.copyTo(output) }
    }

    private fun install(data: JSONObject): String {
        validate(apk,data)
        check(!activity.isDestroyed && !activity.isFinishing)
        // 安装来源的提示交给实际接收 APK 的安装器，允许用户使用默认的第三方安装器。
        val uri = FileProvider.getUriForFile(activity, activity.packageName + ".camera", apk)
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            activity.startActivity(intent)
        } catch (_: android.content.ActivityNotFoundException) {
            throw Problem("update", "未找到安装器，可以另存安装包后手动打开。")
        } catch (_: SecurityException) {
            throw Problem("update", "系统拒绝打开安装包，请查看下方的安装帮助。")
        }
        return "installer"
    }

    @Synchronized fun run(op: String, input: JSONObject): Any {
        if (BuildConfig.DEBUG || BuildConfig.INDEX_KEY.isBlank()) throw Problem("update","当前为测试构建，请手动安装更新包。")
        cancelled = false
        try {
            if (op == "checkUpdate") return checkIndex(input.getString("channel"), input.optString("candidateId"))
            val current = requireNotNull(candidate)
            require(input.getString("sha256") == current.getString("sha256"))
            return if (op == "downloadUpdate") download(current) else install(current)
        } catch (e: Problem) { throw e }
        catch (_: Exception) {
            if (op == "checkUpdate") throw Problem("update", "检查更新失败，请稍后重试。")
            throw Problem("update", "安装包已失效或系统未允许安装，请重新检查更新。")
        }
        finally { call = null }
    }
}
