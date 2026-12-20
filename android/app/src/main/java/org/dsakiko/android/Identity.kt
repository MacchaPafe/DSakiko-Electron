package org.dsakiko.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.UUID

internal fun ByteArray.base64() = Base64.encodeToString(this, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)

// Android 签名为 DER 序列，桌面协议使用两段定长无符号大端数。
internal fun rawSignature(der: ByteArray): ByteArray {
    require(der.size in 8..104 && der[0].toInt() == 48 && der[1].toInt() == der.size - 2)
    var offset = 2
    val result = ByteArray(96)
    repeat(2) { index ->
        require(offset + 2 < der.size && der[offset++].toInt() == 2)
        val length = der[offset++].toInt()
        require(length in 1..49 && offset + length <= der.size && der[offset] >= 0)
        val start = if (der[offset].toInt() == 0) offset + 1 else offset
        offset += length
        require(offset - start in 1..48)
        der.copyInto(result, (index + 1) * 48 - (offset - start), start, offset)
    }
    require(offset == der.size)
    return result
}

internal object Identity {
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun create(): String {
        val alias = "dsakiko-" + UUID.randomUUID()
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        generator.initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp384r1"))
            .setDigests(KeyProperties.DIGEST_SHA384).build())
        generator.generateKeyPair()
        return alias
    }

    fun remove(alias: String) = store().deleteEntry(alias)
    fun publicKey(alias: String) = store().getCertificate(alias).publicKey.encoded.base64()

    fun sign(alias: String, message: String): String {
        val key = store().getKey(alias, null) as PrivateKey
        val signer = Signature.getInstance("SHA384withECDSA")
        signer.initSign(key)
        signer.update(message.toByteArray())
        return rawSignature(signer.sign()).base64()
    }
}
