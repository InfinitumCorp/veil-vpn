package com.infinitum.veilvpn

import android.content.Context
import android.content.Intent
import android.webkit.JavascriptInterface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

/**
 * JavaScript bridge used by the shared VEIL interface (window.VeilAndroid).
 * Every call is asynchronous: JS passes an id and gets the answer via window.__veilReply.
 */
class Bridge(
    private val ctx: Context,
    private val scope: CoroutineScope,
    private val reply: (id: String, result: String?, error: String?) -> Unit,
    private val askVpnPermission: suspend (Intent?) -> Boolean,
    private val openVpnSettings: () -> Unit,
    private val startSignIn: (create: Boolean) -> Unit,
    // AdMob hooks: the server's word on VEIL Premium, and the person turning VEIL off (a natural break).
    private val onPremium: (Boolean) -> Unit = {},
    private val onDisconnected: () -> Unit = {},
) {
    private val api = ControlApi(ctx)
    private val prefs = ctx.getSharedPreferences("veil", Context.MODE_PRIVATE)

    @JavascriptInterface
    fun call(id: String, type: String, payload: String) {
        scope.launch(Dispatchers.IO) {
            try {
                val p = if (payload.isBlank()) JSONObject() else JSONObject(payload)
                reply(id, handle(type, p), null)
            } catch (e: ApiError) {
                reply(id, null, e.code)
            } catch (e: Exception) {
                reply(id, null, e.javaClass.simpleName)
            }
        }
    }

    private suspend fun handle(type: String, p: JSONObject): String = when (type) {
        "state" -> Vpn.snapshot().also {
            if (it.isNull("server")) it.put("server", prefs.getString("last_server", null))
            it.put("network", NetworkGuard.current(ctx))   // decided on the phone, never sent anywhere
        }.toString()
        "servers" -> {
            val res = api.call("GET", "/v1/servers")
            Vpn.noteNetwork(ctx, res.optJSONObject("network"))
            val list: JSONArray = res.getJSONArray("servers")
            for (i in 0 until list.length()) list.getJSONObject(i).let {
                prefs.edit().putString("server_name_${it.getString("id")}", it.getString("city")).apply()
            }
            list.toString()
        }
        "connect" -> connect(connectServer(p))
        "disconnect" -> {
            VeilService.disconnect(ctx)
            withTimeoutOrNull(5_000) { while (Vpn.state != "off") delay(100) }
            if (Vpn.state == "off") onDisconnected()
            Vpn.snapshot().toString()
        }
        "account" -> CidSignIn.account(ctx).toString()
        // HRVST usage collection: the Cumulus ID access token for the interface's collector (hrvst.js).
        "hrvstToken" -> JSONObject().put("token", CidSignIn.accessToken(ctx) ?: JSONObject.NULL)
            .put("owner", CidSignIn.owner(ctx) ?: JSONObject.NULL).toString()
        "signIn" -> { startSignIn(p.optBoolean("create", false)); JSONObject().put("opened", true).toString() }
        "signOut" -> {
            if (Vpn.state != "off") {
                VeilService.disconnect(ctx)
                withTimeoutOrNull(5_000) { while (Vpn.state != "off") delay(100) }
            }
            CidSignIn.signOut(ctx)
            onPremium(false)
            JSONObject().put("signedIn", false).toString()
        }
        // In-app account deletion: the server erases this person's VEIL data, then this device forgets it too.
        "deleteAccount" -> {
            if (Vpn.state != "off") {
                VeilService.disconnect(ctx)
                withTimeoutOrNull(5_000) { while (Vpn.state != "off") delay(100) }
            }
            api.call("POST", "/v1/account/delete", JSONObject().put("confirm", true))
            CidSignIn.signOut(ctx)
            prefs.edit().remove("pass").remove("pass_exp").apply()
            onPremium(false)
            JSONObject().put("ok", true).toString()
        }
        "me" -> api.call("GET", "/v1/me").also { r -> AdPolicy.premiumFrom(r)?.let(onPremium) }.toString()
        "pool" -> api.call("GET", "/v1/pool").toString()
        "revenue" -> api.call("GET", "/v1/revenue").toString()
        "blocked" -> api.call("GET", "/v1/blocked").toString()
        "ad" -> api.call("GET", "/v1/ads?region=" + URLEncoder.encode(p.optString("region", "global"), "UTF-8"))
            .also { r -> AdPolicy.premiumFrom(r)?.let(onPremium) }.toString()
        "adEvent" -> api.call("POST", "/v1/ads/event", JSONObject().put("ad", p.getString("ad")).put("kind", p.getString("kind"))).toString()
        // The free-access gate: one curated ad on start-up unlocks 24 hours of VEIL VPN.
        "passStatus" -> api.passExp().let { exp ->
            if (exp > 0) JSONObject().put("required", true).put("exp", exp).toString()
            else api.call("POST", "/v1/pass/check", JSONObject()).toString()
        }
        "passStart" -> api.call("POST", "/v1/pass/start", JSONObject().put("region", p.optString("region", "global"))).toString()
        "passFinish" -> {
            val r = api.call("POST", "/v1/pass/finish", JSONObject().put("ticket", p.getString("ticket")))
            api.savePass(r.getString("pass"), r.getLong("exp"))
            JSONObject().put("exp", r.getLong("exp")).toString()
        }
        "wallet" -> api.call("POST", "/v1/wallet", JSONObject().put("address", p.opt("address") ?: JSONObject.NULL)).toString()
        "claim" -> api.call("POST", "/v1/claim").toString()
        // A set-up for another device (laptop, iPhone, router): WireGuard needs the public key the
        // interface generated; the private key never leaves the interface. VLESS and Shadowsocks
        // are one credential per node, so they are not sent through Tor with this device.
        "manual" -> {
            val mode = p.getString("mode")
            val proxyMode = mode == "vless" || mode == "vless-ws" || mode == "shadowsocks" || mode == "shadowsocks-ws"
            val body = JSONObject()
                .put("server", p.getString("server")).put("mode", mode).put("manual", true)
                .put("publicKey", p.optString("publicKey", ""))
                .put("tor", if (proxyMode) false else prefs.getBoolean("tor", false))
                .put("block", prefs.getBoolean("block", true))
            if (prefs.getBoolean("geo", false)) body.put("geo", true)
            api.call("POST", "/v1/connect", body).toString()
        }
        "settings" -> JSONObject()
            .put("proto", Vpn.chosenProtocol(ctx))
            .put("ikev2", Ikev2.supported())
            .put("earn", prefs.getBoolean("earn", true))
            .put("auto", prefs.getBoolean("auto", false))
            .put("tor", prefs.getBoolean("tor", false))
            .put("block", prefs.getBoolean("block", true))
            .put("geo", prefs.getBoolean("geo", false))
            .put("alerts", prefs.getBoolean("alerts", true))
            .toString()
        "setting" -> {
            when (val k = p.getString("key")) {
                "earn", "auto" -> prefs.edit().putBoolean(k, p.getBoolean("value")).apply()
                "alerts" -> { prefs.edit().putBoolean(k, p.getBoolean("value")).apply(); NetworkGuard.register(ctx) }
                "tor", "block", "geo" -> {
                    prefs.edit().putBoolean(k, p.getBoolean("value")).apply()
                    // Re-register with the node so it updates this device's Tor, blocking, and geo settings.
                    val server = Vpn.server
                    if (Vpn.state != "off" && server != null) runCatching { Vpn.connect(ctx, server, reconnect = true) }
                }
                "kill" -> openVpnSettings()   // Android's own Always-on VPN + block switch
                "proto" -> {
                    val v = p.getString("value").takeIf { it == "ikev2" || it == "wireguard" } ?: "wireguard"
                    if (v == "ikev2" && !Ikev2.supported()) throw ApiError("ikev2_needs_android_11")
                    val was = Vpn.chosenProtocol(ctx)
                    prefs.edit().putString("proto", v).apply()
                    // Switching while connected: reconnect on the new protocol right away.
                    val server = Vpn.server
                    if (v != was && Vpn.state != "off" && server != null) connect(server)
                }
            }
            "{}"
        }
        else -> throw ApiError("unknown_call")
    }

    /** A blank server means Connect was pressed with no location chosen: reuse the last connection. */
    private fun connectServer(p: JSONObject): String {
        val raw = if (!p.has("server") || p.isNull("server")) "" else p.optString("server", "")
        val id = raw.trim().ifEmpty { prefs.getString("last_server", null)?.trim().orEmpty() }
        if (id.isEmpty()) throw ApiError("no_server")
        return id
    }

    private suspend fun connect(server: String): String {
        // Visible to the UI poll before the service thread runs, and clears a stale error from last time.
        Vpn.begin(server)
        try {
            if (Vpn.chosenProtocol(ctx) == "ikev2") {
                // Android asks once whether VEIL may add its IKEv2 profile (the system's own dialog).
                val ikeBody = JSONObject().put("server", server).put("mode", "ikev2")
                    .put("tor", prefs.getBoolean("tor", false)).put("block", prefs.getBoolean("block", true))
                if (prefs.getBoolean("geo", false)) ikeBody.put("geo", true)
                val r = api.call("POST", "/v1/connect", ikeBody)
                val consent = Ikev2.provision(ctx, r.getJSONObject("ikev2"))
                if (consent != null && !askVpnPermission(consent)) throw ApiError("vpn_permission_denied")
            } else if (!askVpnPermission(null)) throw ApiError("vpn_permission_denied")
            prefs.edit().putString("last_server", server).apply()
            VeilService.connect(ctx, server)
        } catch (e: Exception) {
            if (Vpn.state == "connecting") Vpn.markOff()
            throw e
        }
        // The service keeps going after this. A failure that already tore the tunnel down is reported now,
        // instead of the UI sitting on Connecting until this wait ends.
        withTimeoutOrNull(15_000) {
            while (Vpn.state == "connecting" || (Vpn.state == "off" && Vpn.lastError == null)) delay(250)
        }
        if (Vpn.state == "off" && Vpn.lastError != null) throw ApiError(Vpn.lastError!!)
        return Vpn.snapshot().toString()
    }
}
