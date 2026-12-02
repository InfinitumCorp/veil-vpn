package com.infinitum.veilvpn

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdPolicyTest {
    private val unit = "ca-app-pub-3940256099942544/1033173712" // Google's TEST interstitial
    private val start = 1_000_000L
    private val later = start + AdPolicy.INTERSTITIAL_GRACE_MS

    @Test fun premiumMembersGetNoAdMobAds() {
        assertTrue(AdPolicy.bannerAllowed(false, "ca-app-pub-3940256099942544/9214589741"))
        assertFalse(AdPolicy.bannerAllowed(true, "ca-app-pub-3940256099942544/9214589741"))
        assertFalse(AdPolicy.interstitialDue(true, unit, later, start, 0))
    }

    @Test fun blankUnitTurnsTheFormatOff() {
        assertFalse(AdPolicy.bannerAllowed(false, ""))
        assertFalse(AdPolicy.interstitialDue(false, " ", later, start, 0))
    }

    @Test fun interstitialWaitsForTheGraceAndTheGap() {
        assertFalse(AdPolicy.interstitialDue(false, unit, later - 1, start, 0))
        assertTrue(AdPolicy.interstitialDue(false, unit, later, start, 0))
        val shown = later + 5_000
        assertFalse(AdPolicy.interstitialDue(false, unit, shown + AdPolicy.INTERSTITIAL_GAP_MS - 1, start, shown))
        assertTrue(AdPolicy.interstitialDue(false, unit, shown + AdPolicy.INTERSTITIAL_GAP_MS, start, shown))
    }

    @Test fun retriesBackOffToFifteenMinutes() {
        assertEquals(60_000L, AdPolicy.retryDelayMs(0))
        assertEquals(60_000L, AdPolicy.retryDelayMs(1))
        assertEquals(120_000L, AdPolicy.retryDelayMs(2))
        assertEquals(480_000L, AdPolicy.retryDelayMs(4))
        assertEquals(AdPolicy.RETRY_MAX_MS, AdPolicy.retryDelayMs(5))
        assertEquals(AdPolicy.RETRY_MAX_MS, AdPolicy.retryDelayMs(500))
    }

    @Test fun premiumIsReadFromServerAnswers() {
        assertEquals(true, AdPolicy.premiumFrom(JSONObject().put("premium", true)))
        assertEquals(false, AdPolicy.premiumFrom(JSONObject().put("premium", false).put("signedIn", true)))
        // /v1/ads for a free member is just the ad: says nothing about Premium.
        assertNull(AdPolicy.premiumFrom(JSONObject().put("id", "a1").put("title", "x")))
        assertNull(AdPolicy.premiumFrom(JSONObject().put("premium", JSONObject.NULL)))
        assertNull(AdPolicy.premiumFrom(null))
    }
}
