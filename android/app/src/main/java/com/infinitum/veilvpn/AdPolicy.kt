package com.infinitum.veilvpn

import org.json.JSONObject

/**
 * When the app may show an AdMob ad. Pure logic, so the JVM unit tests cover it.
 *
 * - VEIL Premium members (the control server says `premium: true`) get no AdMob ad at all,
 *   the same rule the server applies to its own curated ads.
 * - The interstitial runs only at a natural break (after the person turns VEIL off), never while
 *   connecting, never in the first minutes after the app opens, and at most once per [INTERSTITIAL_GAP_MS].
 * - A blank ad unit ID turns that format off (a release build without its own interstitial unit).
 */
object AdPolicy {
    const val INTERSTITIAL_GAP_MS = 30 * 60_000L
    const val INTERSTITIAL_GRACE_MS = 2 * 60_000L

    const val RETRY_FIRST_MS = 60_000L
    const val RETRY_MAX_MS = 15 * 60_000L

    /**
     * How long to wait before asking AdMob again after the [failures]th failed load in a row (1-based):
     * one minute, doubling to at most fifteen. Ad servers are unreachable on some networks for a
     * while (or for good), so the app keeps trying gently instead of giving up for the session.
     */
    fun retryDelayMs(failures: Int): Long {
        if (failures <= 1) return RETRY_FIRST_MS
        val shift = (failures - 1).coerceAtMost(10)
        return (RETRY_FIRST_MS shl shift).coerceAtMost(RETRY_MAX_MS)
    }

    fun bannerAllowed(premium: Boolean, unitId: String): Boolean = !premium && unitId.isNotBlank()

    fun interstitialDue(premium: Boolean, unitId: String, nowMs: Long, appStartMs: Long, lastShownMs: Long): Boolean {
        if (premium || unitId.isBlank()) return false
        if (nowMs - appStartMs < INTERSTITIAL_GRACE_MS) return false
        return lastShownMs <= 0 || nowMs - lastShownMs >= INTERSTITIAL_GAP_MS
    }

    /**
     * What a control-server answer says about Premium: true/false from `/v1/me`, true from `/v1/ads`
     * (which only carries the field for Premium members), or null when the answer does not say.
     */
    fun premiumFrom(answer: JSONObject?): Boolean? =
        if (answer != null && answer.has("premium") && !answer.isNull("premium")) answer.optBoolean("premium", false) else null
}
