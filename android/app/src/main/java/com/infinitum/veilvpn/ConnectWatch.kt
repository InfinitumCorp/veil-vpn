package com.infinitum.veilvpn

/**
 * Pure decisions for the connect supervisor. No Android types, so the table in
 * shared/connect-watch.js can lock the same limits and outcomes.
 *
 * "on" is still only after a real handshake or a real Xray probe. This only decides how long
 * Connect may sit on "connecting", and when to switch to the existing Xray tunnel instead.
 */
object ConnectWatch {
    const val HANDSHAKE_WAIT_MS = 20_000L
    const val PROBE_WAIT_MS = 20_000L
    const val TUNNEL_GRACE_MS = 5_000L

    /** Same default as the control server's OBFUSCATE_COUNTRIES. */
    val OBFUSCATE_ISO = setOf("RU", "BY", "IR", "CN", "TM")

    /** MCCs for those countries. Still set on Wi-Fi when the telephony ISO reads come back empty. */
    val OBFUSCATE_MCC = setOf(250, 257, 432, 460, 438)

    private val XRAY = setOf("vless", "proxy")

    enum class Action { WAIT, FALL_BACK, FAIL }

    data class NetworkHint(val recommend: String?, val country: String?)

    fun wantsStealth(until: Long, now: Long, recommend: String?, countries: List<String?>, mcc: Int): Boolean {
        if (until > now) return true
        if (recommend == "amneziawg") return true
        // The control server just saw this network. A SIM that is still from an obfuscated
        // country must not force Xray while the phone is somewhere WireGuard works.
        if (recommend == "wireguard") return false
        if (countries.any { OBFUSCATE_ISO.contains(it?.trim()?.uppercase()) }) return true
        return OBFUSCATE_MCC.contains(mcc)
    }

    fun networkHint(recommend: String?, country: String?): NetworkHint {
        val rec = if (recommend == "amneziawg" || recommend == "wireguard") recommend else null
        val raw = country?.trim()?.uppercase() ?: ""
        val cc = if (raw.length == 2 && raw.all { it in 'A'..'Z' } && raw != "XX" && raw != "T1") raw else null
        return NetworkHint(rec, cc)
    }

    fun decide(protocol: String, state: String, waitedMs: Long, tunnelUp: Boolean, triedFallback: Boolean, everOn: Boolean): Action {
        val waited = waitedMs.coerceAtLeast(0L)
        val xray = protocol in XRAY
        val firstAttempt = state == "connecting" || (state == "error" && !everOn)
        if (!firstAttempt) return Action.WAIT
        if (xray && !tunnelUp && waited >= TUNNEL_GRACE_MS) return Action.FAIL
        if (protocol == "wireguard" && !triedFallback && !tunnelUp && waited >= TUNNEL_GRACE_MS) return Action.FALL_BACK
        if (state == "error" && protocol == "wireguard" && !triedFallback) return Action.FALL_BACK
        if (state != "connecting") return Action.WAIT
        val limit = if (xray || triedFallback) PROBE_WAIT_MS else HANDSHAKE_WAIT_MS
        if (waited < limit) return Action.WAIT
        if (protocol == "wireguard" && !triedFallback) return Action.FALL_BACK
        return Action.FAIL
    }
}
