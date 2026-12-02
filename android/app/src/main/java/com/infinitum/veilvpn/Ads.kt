package com.infinitum.veilvpn

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.widget.FrameLayout
import com.google.android.gms.ads.AdListener
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.ads.mediation.admob.AdMobAdapter
import com.google.android.gms.ads.MobileAds
import com.google.android.gms.ads.interstitial.InterstitialAd
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback
import com.google.android.ump.ConsentRequestParameters
import com.google.android.ump.UserMessagingPlatform
import java.util.concurrent.atomic.AtomicBoolean

/**
 * AdMob in the app: a banner in a skinny ticker strip along the bottom of the VEIL interface, and an
 * interstitial at a natural break (after the person turns VEIL off; see [AdPolicy]). It asks for consent
 * first through Google's User Messaging Platform (required in the EEA, UK and Switzerland) and only
 * then starts the SDK and loads an ad. The strip stays collapsed until an ad has actually loaded.
 * The banner is AdMob's fixed 320x50 size, the thinnest standard one; AdMob does not allow shrinking,
 * clipping or animating the ad itself, so the ticker look comes from the strip around it.
 *
 * VEIL Premium members get neither: [setPremium] removes the banner and stops interstitials. The last
 * known answer is kept, so a Premium member does not see a banner flash up on the next start.
 */
class Ads(private val activity: Activity, private val strip: View, private val slot: FrameLayout) {
    private var banner: AdView? = null
    private var interstitial: InterstitialAd? = null
    private var interstitialLoading = false
    private var bannerFailures = 0
    private var interstitialFailures = 0
    private val main = Handler(Looper.getMainLooper())
    private val started = AtomicBoolean(false)
    private val appStart = SystemClock.elapsedRealtime()
    private val prefs = activity.getSharedPreferences("veil", Context.MODE_PRIVATE)
    @Volatile private var premium = prefs.getBoolean(PREMIUM_KEY, false)
    // True when Google's consent service could not be reached (it is blocked on some networks,
    // e.g. in Russia). Ads are then requested non-personalized only.
    @Volatile private var npa = false

    fun start() {
        val consent = UserMessagingPlatform.getConsentInformation(activity)
        consent.requestConsentInfoUpdate(activity, ConsentRequestParameters.Builder().build(), {
            UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity) { e ->
                if (e != null) Log.w(TAG, "consent form: ${e.message}")
                if (consent.canRequestAds()) startSdk()
            }
        }, { e ->
            Log.w(TAG, "consent service unreachable (${e.message}); non-personalized ads only")
            if (!consent.canRequestAds()) npa = true
            startSdk()
        })
        // Consent given in an earlier session: no need to wait for the update.
        if (consent.canRequestAds()) startSdk()
    }

    /** The control server's latest word on VEIL Premium. Safe to call from any thread. */
    fun setPremium(value: Boolean) {
        if (value == premium) return
        premium = value
        prefs.edit().putBoolean(PREMIUM_KEY, value).apply()
        activity.runOnUiThread {
            if (value) {
                banner?.destroy(); banner = null
                slot.removeAllViews()
                strip.visibility = View.GONE
                interstitial = null
            } else if (started.get()) {
                loadBanner()
                loadInterstitial()
            }
        }
    }

    /** Called after the person turned VEIL off. Shows the interstitial when [AdPolicy] says it is due. */
    fun onNaturalBreak() = activity.runOnUiThread {
        val ad = interstitial ?: return@runOnUiThread loadInterstitial()
        val now = SystemClock.elapsedRealtime()
        if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
        if (!AdPolicy.interstitialDue(premium, BuildConfig.ADMOB_INTERSTITIAL_ID, now, appStart, lastInterstitial)) return@runOnUiThread
        lastInterstitial = now
        interstitial = null
        ad.fullScreenContentCallback = object : FullScreenContentCallback() {
            override fun onAdDismissedFullScreenContent() { loadInterstitial() }
            override fun onAdFailedToShowFullScreenContent(error: com.google.android.gms.ads.AdError) {
                Log.w(TAG, "interstitial not shown: ${error.code} ${error.message}")
                loadInterstitial()
            }
        }
        ad.show(activity)
    }

    private fun startSdk() {
        if (!started.compareAndSet(false, true)) return
        Thread { MobileAds.initialize(activity) {} }.start()
        activity.runOnUiThread { loadBanner(); loadInterstitial() }
    }

    private fun request(): AdRequest {
        val req = AdRequest.Builder()
        if (npa) req.addNetworkExtrasBundle(AdMobAdapter::class.java, Bundle().apply { putString("npa", "1") })
        return req.build()
    }

    private fun loadBanner() {
        if (activity.isFinishing || activity.isDestroyed) return
        if (!AdPolicy.bannerAllowed(premium, BuildConfig.ADMOB_BANNER_ID) || banner != null) return
        val ad = AdView(activity).apply {
            adUnitId = BuildConfig.ADMOB_BANNER_ID
            setAdSize(AdSize.BANNER)
            adListener = object : AdListener() {
                override fun onAdLoaded() {
                    bannerFailures = 0
                    strip.visibility = if (premium) View.GONE else View.VISIBLE
                }
                override fun onAdFailedToLoad(error: LoadAdError) {
                    Log.w(TAG, "banner not loaded: ${error.code} ${error.message}")
                    strip.visibility = View.GONE
                    // Try again later on the same view (the strip stays collapsed meanwhile).
                    val wait = AdPolicy.retryDelayMs(++bannerFailures)
                    main.postDelayed({ if (banner === this@apply && !premium) loadAd(request()) }, wait)
                }
            }
        }
        banner = ad
        slot.removeAllViews()
        slot.addView(ad)
        ad.loadAd(request())
    }

    private fun loadInterstitial() {
        if (!started.get() || premium || interstitialLoading || interstitial != null) return
        if (BuildConfig.ADMOB_INTERSTITIAL_ID.isBlank() || activity.isFinishing || activity.isDestroyed) return
        interstitialLoading = true
        InterstitialAd.load(activity, BuildConfig.ADMOB_INTERSTITIAL_ID, request(), object : InterstitialAdLoadCallback() {
            override fun onAdLoaded(ad: InterstitialAd) {
                interstitialLoading = false
                interstitialFailures = 0
                if (!premium) interstitial = ad
            }
            override fun onAdFailedToLoad(error: LoadAdError) {
                interstitialLoading = false
                Log.w(TAG, "interstitial not loaded: ${error.code} ${error.message}")
                main.postDelayed(::loadInterstitial, AdPolicy.retryDelayMs(++interstitialFailures))
            }
        })
    }

    private companion object {
        const val TAG = "VeilAds"
        const val PREMIUM_KEY = "premium"
        // Process-wide, so recreating the activity (rotation) does not reset the frequency cap.
        @Volatile var lastInterstitial = 0L
    }

    fun pause() { banner?.pause() }
    fun resume() { banner?.resume() }
    fun destroy() {
        main.removeCallbacksAndMessages(null)
        banner?.destroy(); banner = null; interstitial = null
    }
}
