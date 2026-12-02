import Foundation

/// What VEIL VPN sends to HRVST, and nothing more. The same allowlist as `veil-vpn/hrvst.js`
/// (Android app and extensions). Never sent: websites, hosts, DNS, IP addresses, the VPN location,
/// Wi-Fi names, wallet addresses, Cumulus ID profile fields, ad ids or anything the person typed.
public enum VeilUsage {
    public static let app = "veil-vpn"

    static let surfaces: Set<String> = ["android", "extension", "ios", "macos"]
    static let protocols: Set<String> = ["wireguard", "ikev2", "openvpn", "proxy"]
    static let settingKeys: Set<String> = ["block", "geo", "alerts", "kill", "tor", "auto", "earn", "proto", "vless", "shadowsocks", "ws"]
    /// The app's tabs, sent as HRVST's catalog event `screen.view` (route `/<tab>`), like `SCREENS` in hrvst.js.
    public static let screens: Set<String> = ["connect", "servers", "earn", "revenue", "settings"]

    public enum Prop: Sendable {
        case bool(Bool)
        case text(String)
        case number(Double)
    }

    private typealias Check = (Prop) -> HRVSTUsage.Value?

    private static func oneOf(_ set: Set<String>) -> Check {
        { if case .text(let s) = $0, set.contains(s) { return .text(s) }; return nil }
    }
    private static let bool: Check = { if case .bool(let b) = $0 { return .bool(b) }; return nil }
    private static let code: Check = {
        if case .text(let s) = $0, s.range(of: "^[a-z0-9_-]{1,40}$", options: .regularExpression) != nil { return .text(s) }
        return nil
    }
    /// Whole minutes, capped at a day.
    private static let minutes: Check = {
        if case .number(let n) = $0, n.isFinite, n >= 0 { return .number(min(1440, n.rounded())) }
        return nil
    }
    /// `/<tab>` for one of the app's tabs; nothing else.
    private static let route: Check = {
        if case .text(let s) = $0, s.hasPrefix("/"), screens.contains(String(s.dropFirst())) { return .text(s) }
        return nil
    }
    private static let settingValue: Check = {
        switch $0 {
        case .bool(let b): return .bool(b)
        case .text(let s) where protocols.contains(s): return .text(s)
        default: return nil
        }
    }

    private static let events: [String: [String: Check]] = [
        "app_open": ["surface": oneOf(surfaces)],
        "connect": ["protocol": oneOf(protocols), "tor": bool, "block": bool],
        "connect_failed": ["reason": code],
        "disconnect": ["minutes": minutes],
        "setting": ["key": oneOf(settingKeys), "value": settingValue],
        "pass_unlocked": [:],
        "sign_in": [:],
        "screen.view": ["route": route, "from": route],
    ]

    /// The cleaned properties for one event, or nil when VEIL VPN does not record that event.
    public static func props(_ name: String, _ input: [String: Prop] = [:]) -> [String: HRVSTUsage.Value]? {
        guard let spec = events[name] else { return nil }
        var out: [String: HRVSTUsage.Value] = [:]
        for (key, check) in spec {
            if let raw = input[key], let value = check(raw) { out[key] = value }
        }
        return out
    }

    /// The HRVST server from the build (`VEIL_HRVST_URL`). Empty or not https: no collection.
    public static func endpoint(_ raw: String?) -> URL? {
        guard var raw = raw?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else { return nil }
        while raw.hasSuffix("/") { raw.removeLast() }
        guard let url = URL(string: raw + "/v1/usage"), url.scheme == "https", url.host != nil else { return nil }
        return url
    }
}

public extension HRVSTUsage {
    /// Track a VEIL VPN event through the allowlist; unknown events are dropped. Signed out, nothing is
    /// recorded (privacy policy, section 04), so nothing waits on the device for a later sign-in.
    func trackVeil(_ name: String, _ props: [String: VeilUsage.Prop] = [:]) async {
        guard isEnabled, let cleaned = VeilUsage.props(name, props) else { return }
        await track(name, cleaned.isEmpty ? nil : cleaned)
    }

    /// A tab was shown (`screen.view`), with the tab before it. The same tab twice, or an unknown one, is not sent.
    func trackScreen(_ tab: String, from previous: String? = nil) async {
        guard VeilUsage.screens.contains(tab), tab != previous else { return }
        var props: [String: VeilUsage.Prop] = ["route": .text("/" + tab)]
        if let previous, VeilUsage.screens.contains(previous) { props["from"] = .text("/" + previous) }
        await trackVeil("screen.view", props)
    }
}
