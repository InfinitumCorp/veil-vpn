package com.infinitum.veilvpn

import android.content.Context
import android.util.Base64
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * inf512-v1 for Android: a 512-bit master key (64 random bytes) wrapped by the Android Keystore
 * ([KeyVault]); HKDF-SHA-512 subkeys; AES-256-GCM with a fresh random 96-bit nonce per record.
 * Envelope (same as the Node and extension code): "INF5" | 1 | 1 (GCM) | salt16 | nonce12 | ciphertext+tag,
 * Base64. There is no "AES-512": the cipher is AES-256 and the 512 bits are key material.
 * Only javax.crypto primitives are used; HKDF below is RFC 5869 over HmacSHA512.
 */
object Inf512 {
    /** Base64 of the "INF5" magic: marks a sealed value. */
    const val PREFIX = "SU5GN"
    private const val SALT = 16
    private const val NONCE = 12
    private val rng = SecureRandom()

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA512").apply { init(SecretKeySpec(key, "HmacSHA512")) }.doFinal(data)

    /** RFC 5869 HKDF with SHA-512. */
    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, len: Int): ByteArray {
        val prk = hmac(if (salt.isEmpty()) ByteArray(64) else salt, ikm)
        var t = ByteArray(0)
        val out = java.io.ByteArrayOutputStream()
        var i = 1
        while (out.size() < len) {
            t = hmac(prk, t + info + byteArrayOf(i.toByte()))
            out.write(t); i++
        }
        return out.toByteArray().copyOf(len)
    }

    private fun info(purpose: String) = "inf512-v1|veil-vpn-android|$purpose|".toByteArray()

    /** The 512-bit master: created once, kept only as a Keystore-wrapped value. */
    private fun master(ctx: Context): ByteArray {
        val prefs = ctx.applicationContext.getSharedPreferences("veil", Context.MODE_PRIVATE)
        prefs.getString("inf512_master", null)?.let { s ->
            runCatching { Base64.decode(KeyVault.open(s), Base64.NO_WRAP) }.getOrNull()?.takeIf { it.size == 64 }?.let { return it }
        }
        val m = ByteArray(64).also { rng.nextBytes(it) }
        prefs.edit().putString("inf512_master", KeyVault.seal(Base64.encodeToString(m, Base64.NO_WRAP))).apply()
        return m
    }

    fun isSealed(v: String?) = v != null && v.startsWith(PREFIX)

    fun seal(ctx: Context, plain: String, purpose: String): String {
        val salt = ByteArray(SALT).also { rng.nextBytes(it) }
        val nonce = ByteArray(NONCE).also { rng.nextBytes(it) }
        val head = byteArrayOf('I'.code.toByte(), 'N'.code.toByte(), 'F'.code.toByte(), '5'.code.toByte(), 1, 1) + salt + nonce
        val key = SecretKeySpec(hkdf(master(ctx), salt, info(purpose), 32), "AES")
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce)); updateAAD(head + info(purpose))
        }
        return Base64.encodeToString(head + c.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    /** Throws if the value was tampered with, belongs to another purpose, or the master key is gone. */
    fun open(ctx: Context, sealed: String, purpose: String): String {
        val u = Base64.decode(sealed, Base64.NO_WRAP)
        require(u.size > 34 + 16 && u[4].toInt() == 1 && u[5].toInt() == 1) { "bad envelope" }
        val head = u.copyOfRange(0, 34)
        val key = SecretKeySpec(hkdf(master(ctx), head.copyOfRange(6, 6 + SALT), info(purpose), 32), "AES")
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, head.copyOfRange(6 + SALT, 34))); updateAAD(head + info(purpose))
        }
        return String(c.doFinal(u, 34, u.size - 34), Charsets.UTF_8)
    }
}

/** SharedPreferences helpers: sensitive values are sealed; a plain value from an older version is read as-is. */
object SecurePrefs {
    fun get(ctx: Context, prefs: android.content.SharedPreferences, key: String): String? {
        val v = prefs.getString(key, null) ?: return null
        if (!Inf512.isSealed(v)) return v   // legacy plain text; sealed on the next write
        return runCatching { Inf512.open(ctx, v, key) }.getOrNull()
            ?: run { prefs.edit().remove(key).apply(); null }  // unreadable (tampered or key lost): treat as signed out
    }
    fun put(ctx: Context, edit: android.content.SharedPreferences.Editor, key: String, value: String) =
        edit.putString(key, Inf512.seal(ctx, value, key))
}
