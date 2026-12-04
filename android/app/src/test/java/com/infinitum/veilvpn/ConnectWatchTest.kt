package com.infinitum.veilvpn

import com.infinitum.veilvpn.ConnectWatch.Action
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Same table as test/connect-watch.test.js, run against the Kotlin the app ships. */
class ConnectWatchTest {
    private fun decide(
        protocol: String = "wireguard",
        state: String = "connecting",
        waitedMs: Long = 0,
        tunnelUp: Boolean = true,
        triedFallback: Boolean = false,
        everOn: Boolean = false,
    ) = ConnectWatch.decide(protocol, state, waitedMs, tunnelUp, triedFallback, everOn)

    @Test fun handshakeThatNeverArrivesFallsBackOnceThenFails() {
        assertEquals(Action.WAIT, decide(waitedMs = ConnectWatch.HANDSHAKE_WAIT_MS - 1))
        assertEquals(Action.FALL_BACK, decide(waitedMs = ConnectWatch.HANDSHAKE_WAIT_MS))
        assertEquals(Action.FAIL, decide(waitedMs = ConnectWatch.HANDSHAKE_WAIT_MS, triedFallback = true))
        assertEquals(Action.WAIT, decide(protocol = "vless", waitedMs = ConnectWatch.PROBE_WAIT_MS - 1))
        assertEquals(Action.FAIL, decide(protocol = "vless", waitedMs = ConnectWatch.PROBE_WAIT_MS))
        assertEquals(Action.FAIL, decide(protocol = "proxy", waitedMs = ConnectWatch.PROBE_WAIT_MS))
    }

    @Test fun tunnelThatDiesBeforeTheFirstHandshakeSwitches() {
        assertEquals(Action.WAIT, decide(tunnelUp = false, waitedMs = ConnectWatch.TUNNEL_GRACE_MS - 1))
        assertEquals(Action.FALL_BACK, decide(tunnelUp = false, waitedMs = ConnectWatch.TUNNEL_GRACE_MS))
        assertEquals(Action.FALL_BACK, decide(state = "error", tunnelUp = false))
        // Already protected once: the supervisor reconnects the same protocol instead.
        assertEquals(Action.WAIT, decide(state = "error", everOn = true, waitedMs = 60_000))
        assertEquals(Action.WAIT, decide(state = "on", waitedMs = 60_000))
        assertEquals(Action.WAIT, decide(state = "off", waitedMs = 60_000))
    }

    @Test fun xrayAndIkev2FailClosed() {
        assertEquals(Action.FAIL, decide(protocol = "vless", tunnelUp = false, waitedMs = ConnectWatch.TUNNEL_GRACE_MS))
        assertEquals(Action.WAIT, decide(protocol = "ikev2", tunnelUp = false, waitedMs = ConnectWatch.TUNNEL_GRACE_MS))
        assertEquals(Action.FAIL, decide(protocol = "ikev2", waitedMs = ConnectWatch.HANDSHAKE_WAIT_MS))
        assertEquals(Action.FAIL, decide(triedFallback = true, tunnelUp = false, waitedMs = 60_000))
    }

    @Test fun negativeWaitIsTreatedAsZero() {
        assertEquals(Action.WAIT, decide(waitedMs = -5_000))
    }

    @Test fun stealthFollowsCountryMccAndServerHint() {
        val now = 1_000_000L
        assertFalse(ConnectWatch.wantsStealth(0, now, null, listOf("", null), 0))
        assertTrue(ConnectWatch.wantsStealth(0, now, "amneziawg", listOf("", null), 0))
        assertTrue(ConnectWatch.wantsStealth(0, now, null, listOf("ru"), 0))
        assertTrue(ConnectWatch.wantsStealth(0, now, null, listOf("  RU "), 0))
        assertTrue(ConnectWatch.wantsStealth(0, now, null, emptyList(), 250))
        assertFalse(ConnectWatch.wantsStealth(0, now, null, listOf("DE"), 262))
        assertTrue(ConnectWatch.wantsStealth(now + 1, now, "wireguard", listOf("DE"), 262))
        assertFalse(ConnectWatch.wantsStealth(0, now, "wireguard", listOf("RU"), 250))
        assertTrue(ConnectWatch.wantsStealth(now - 1, now, null, listOf("BY"), 0))
    }

    @Test fun networkHintIgnoresUnknownValues() {
        assertEquals(ConnectWatch.NetworkHint("amneziawg", "RU"), ConnectWatch.networkHint("amneziawg", "ru"))
        assertEquals(ConnectWatch.NetworkHint("wireguard", null), ConnectWatch.networkHint("wireguard", null))
        assertEquals(ConnectWatch.NetworkHint(null, null), ConnectWatch.networkHint("nope", "XX"))
        assertEquals(ConnectWatch.NetworkHint(null, null), ConnectWatch.networkHint("", "T1"))
        assertEquals(ConnectWatch.NetworkHint(null, null), ConnectWatch.networkHint(null, "null"))
    }
}
