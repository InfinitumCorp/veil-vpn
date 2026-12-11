package com.infinitum.veilvpn
import android.app.Activity
import android.content.Context
import android.view.View
import android.view.ViewGroup
object BuildConfig {
    const val CONTROL_URL = ""; const val CID_ISSUER = ""; const val CID_SCHEME = ""; const val CID_RETURN = ""
    const val GEO_ROUTING = false; const val DEBUG = true; const val ADMOB_BANNER_ID = ""
}
object R { object drawable { const val ic_notify = 0 } }
class Ads(a: Activity, s: View, slot: ViewGroup) { fun start() {}; fun pause() {}; fun resume() {}; fun destroy() {} }
object Analytics { fun start(c: Context) {} }
