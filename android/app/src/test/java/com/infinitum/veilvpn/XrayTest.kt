package com.infinitum.veilvpn

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class XrayTest {
    private fun rules(cfg: JSONObject): List<JSONObject> =
        cfg.getJSONObject("routing").getJSONArray("rules").let { a -> (0 until a.length()).map { a.getJSONObject(it) } }

    @Test fun proxyTunnelBlocksUdpButAnswersDns() {
        val out = Xray.proxyOutbound(JSONObject().put("host", "zrh-1.vpn.example").put("port", 443).put("password", "pw"), "203.0.113.7")
        val cfg = JSONObject(Xray.config(out, udp = false))
        val first = cfg.getJSONArray("outbounds").getJSONObject(0)
        assertEquals(Xray.TAG, first.getString("tag"))
        assertEquals("tun", cfg.getJSONArray("inbounds").getJSONObject(0).getString("protocol"))
        val r = rules(cfg)
        assertEquals("dns-out", r[0].getString("outboundTag"))
        assertEquals("53", r[0].getString("port"))
        assertEquals("block", r[1].getString("outboundTag"))
    }

    @Test fun vlessTunnelCarriesUdp() {
        val cfg = JSONObject(Xray.config(JSONObject().put("tag", Xray.TAG).put("protocol", "vless"), udp = true))
        assertEquals(Xray.TAG, rules(cfg)[1].getString("outboundTag"))
    }

    @Test fun proxyOutboundDialsTheIpWithTheNodeNameForTls() {
        val o = Xray.proxyOutbound(JSONObject().put("host", "zrh-1.vpn.example").put("port", 443).put("username", "u").put("password", "pw"), "203.0.113.7")
        val server = o.getJSONObject("settings").getJSONArray("servers").getJSONObject(0)
        assertEquals("203.0.113.7", server.getString("address"))
        assertEquals(443, server.getInt("port"))
        assertEquals("u", server.getJSONArray("users").getJSONObject(0).getString("user"))
        val stream = o.getJSONObject("streamSettings")
        assertEquals("tls", stream.getString("security"))
        assertEquals("zrh-1.vpn.example", stream.getJSONObject("tlsSettings").getString("serverName"))
    }

    @Test fun plainHttpProxyHasNoTls() {
        val o = Xray.proxyOutbound(JSONObject().put("host", "h").put("port", 8080).put("scheme", "http").put("password", "pw"), "10.0.2.2")
        assertEquals("none", o.getJSONObject("streamSettings").getString("security"))
        assertFalse(o.getJSONObject("streamSettings").has("tlsSettings"))
        assertEquals("veil", o.getJSONObject("settings").getJSONArray("servers").getJSONObject(0)
            .getJSONArray("users").getJSONObject(0).getString("user"))
    }

    @Test fun vlessOutboundSwapsOnlyTheAddressAndLeavesTheBundleAlone() {
        val vnext = JSONArray().put(JSONObject().put("address", "zrh-1.vpn.example").put("port", 2053))
        val bundle = JSONObject().put("xray", JSONObject().put("outbounds", JSONArray()
            .put(JSONObject().put("tag", "direct").put("protocol", "freedom"))
            .put(JSONObject().put("tag", Xray.TAG).put("protocol", "vless").put("settings", JSONObject().put("vnext", vnext)))))
        val o = Xray.vlessOutbound(bundle, "203.0.113.7")
        assertEquals("203.0.113.7", o.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getString("address"))
        assertEquals("zrh-1.vpn.example", vnext.getJSONObject(0).getString("address"))
    }

    @Test fun isIpRecognisesLiterals() {
        assertTrue(Xray.isIp("203.0.113.7"))
        assertTrue(Xray.isIp("2001:db8::1"))
        assertFalse(Xray.isIp("zrh-1.vpn.example"))
    }
}
