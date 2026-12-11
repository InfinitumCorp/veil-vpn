package com.infinitum.veilvpn

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Foreground service that supervises the tunnel while it is on: checks the WireGuard
 * handshake (or the Xray tunnel's probe) every 5 s, falls back from WireGuard to VLESS / the
 * HTTPS proxy when the handshake never arrives or the data stalls, reconnects with backoff,
 * keeps the control-server session fresh, and sends one reward heartbeat a minute while the
 * user is actively using the phone. A wait that runs out tears the tunnel down and says why.
 */
class VeilService : Service() {
    companion object {
        const val ACTION_CONNECT = "connect"
        const val ACTION_DISCONNECT = "disconnect"
        const val EXTRA_SERVER = "server"
        private const val CHANNEL = "vpn"
        private const val NOTIFY_ID = 1

        fun connect(ctx: Context, server: String) = ctx.startForegroundService(
            Intent(ctx, VeilService::class.java).setAction(ACTION_CONNECT).putExtra(EXTRA_SERVER, server))

        fun disconnect(ctx: Context) = ctx.startService(Intent(ctx, VeilService::class.java).setAction(ACTION_DISCONNECT))
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CONNECT -> {
                val extra = intent.getStringExtra(EXTRA_SERVER)?.trim().orEmpty()
                val server = extra.ifEmpty {
                    getSharedPreferences("veil", MODE_PRIVATE).getString("last_server", null)?.trim().orEmpty()
                }
                if (server.isEmpty()) return START_NOT_STICKY
                goForeground("Connecting…")
                loop?.cancel()
                loop = scope.launch { supervise(server) }
            }
            ACTION_DISCONNECT -> {
                loop?.cancel()
                loop = scope.launch {
                    Vpn.disconnect(this@VeilService)
                    // The server call above can take a while. If Connect was asked for meanwhile, this
                    // job is cancelled and the service has to stay up for the new connection.
                    if (isActive) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun supervise(server: String) {
        try { Vpn.connect(this, server) } catch (e: Exception) {
            if (!currentCoroutineContext().isActive) return   // a newer connect or disconnect owns the service
            // Started from an alert's "Protect now" with the app closed: say why it did not work.
            NetworkGuard.failed(this, (e as? ApiError)?.code ?: Vpn.lastError)
            stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return
        }
        // Already on Xray: a later timeout is a failure, not a second switch.
        var triedFallback = Vpn.protocol != "wireguard"
        val api = ControlApi(this)
        val prefs = getSharedPreferences("veil", MODE_PRIVATE)
        var lastBeat = 0L
        var lastRefresh = System.currentTimeMillis()
        var backoff = 3_000L
        var lastShown = ""

        suspend fun switchToStealth(giveUpOnFailure: Boolean): Boolean {
            goForeground("Switching to a protocol this network allows…"); lastShown = ""
            val err = runCatching { Vpn.fallBack(this@VeilService) }.exceptionOrNull()
            if (err != null) {
                // not_connected: the user disconnected meanwhile, so there is nothing to report.
                val code = (err as? ApiError)?.code ?: "handshake_timeout"
                // A newer connect or disconnect cancelled this job: the tunnel is theirs now, leave it.
                if (giveUpOnFailure && code != "not_connected" && currentCoroutineContext().isActive) giveUp(code)
                return false
            }
            delay(2_000)
            return true
        }

        while (currentCoroutineContext().isActive) {
            val now = System.currentTimeMillis()
            val st = Vpn.check(this)
            val label = when (st) {
                "on" -> "Protected · ${serverName(server)}"
                "error" -> "Connection lost · reconnecting"
                else -> "Connecting…"
            }
            if (label != lastShown) { goForeground(label); lastShown = label }
            if (st == "on") NetworkGuard.clear(this)   // the unsafe-network alert has been dealt with

            // WireGuard handshakes but nothing comes back: move to VLESS / the HTTPS proxy.
            if (Vpn.stalled() && !triedFallback) {
                triedFallback = true
                if (switchToStealth(giveUpOnFailure = false)) continue
            }

            when (Vpn.nextAction(Vpn.interfaceUp(this), triedFallback)) {
                // Handshake never arrived, or the interface went down before it did.
                ConnectWatch.Action.FALL_BACK -> {
                    triedFallback = true
                    if (!switchToStealth(giveUpOnFailure = true)) return
                    continue
                }
                ConnectWatch.Action.FAIL -> {
                    // `scope` stays active until the service ends; this job's own state says whether it still owns the tunnel.
                    if (!currentCoroutineContext().isActive) return
                    giveUp("handshake_timeout")
                    return
                }
                ConnectWatch.Action.WAIT -> {}
            }

            if (st == "error") {
                // Was protected, or a renewal failed. Reconnect the same protocol; traffic stays held.
                delay(backoff)
                runCatching { Vpn.connect(this, server, reconnect = true) }
                backoff = (backoff * 2).coerceAtMost(60_000L)
                continue
            }
            backoff = 3_000L

            // The control server's connection lease lasts 15 minutes; renew it every 10.
            if (now - lastRefresh > 600_000L) {
                val renewed = runCatching { Vpn.connect(this, server, reconnect = true) }.isSuccess
                // A failed renewal is tried again in a minute, while the lease still has time to run.
                lastRefresh = if (renewed) now else now - 540_000L
            }
            if (st == "on" && now - lastBeat >= 60_000L && prefs.getBoolean("earn", true)) {
                lastBeat = now
                val active = (getSystemService(POWER_SERVICE) as PowerManager).isInteractive
                runCatching { api.call("POST", "/v1/heartbeat", JSONObject().put("active", active)) }
                    .onFailure { if ((it as? ApiError)?.code == "not_connected") runCatching { Vpn.connect(this, server, reconnect = true) } }
            }
            delay(5_000)
        }
    }

    /** Stop waiting. The tunnel comes down and [code] is what the interface shows. */
    private fun giveUp(code: String) {
        Vpn.abandon(this, code)
        NetworkGuard.failed(this, code)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun serverName(id: String) =
        getSharedPreferences("veil", MODE_PRIVATE).getString("server_name_$id", null) ?: id

    private fun goForeground(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "VPN status", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, VeilService::class.java).setAction(ACTION_DISCONNECT), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle("VEIL</>™")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Disconnect", stop).build())
            .build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(NOTIFY_ID, n)
    }

    override fun onDestroy() { scope.cancel(); super.onDestroy() }
}
