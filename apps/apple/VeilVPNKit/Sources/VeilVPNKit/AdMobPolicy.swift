import Foundation

/// Google's official TEST AdMob IDs for iOS. They serve test ads only and are what every build uses
/// until VEIL VPN's own AdMob app and units are set (`VEIL_ADMOB_*` in `Config/Shared.xcconfig`).
/// Replace them with VEIL VPN's production IDs, never another product's.
public enum AdMobTestIDs {
    public static let app = "ca-app-pub-3940256099942544~1458002511"
    public static let banner = "ca-app-pub-3940256099942544/2934735716"
    public static let interstitial = "ca-app-pub-3940256099942544/4411468910"

    /// True for any of Google's sample IDs (iOS or Android), which a store build must not ship.
    public static func isTest(_ id: String) -> Bool { id.hasPrefix("ca-app-pub-3940256099942544") }
}

/// When the app may show an AdMob ad. The same rules as the Android app (`AdPolicy.kt`):
/// - VEIL Premium members get no AdMob ad at all.
/// - The interstitial runs only at a natural break (after the person turns VEIL off), never in the
///   first minutes after the app opens, and at most once per `interstitialGap`.
/// - A blank unit ID turns that format off.
/// - Failed loads are retried after 1, 2, 4, 8 and then every 15 minutes.
public enum AdMobPolicy {
    public static let interstitialGap: TimeInterval = 30 * 60
    public static let interstitialGrace: TimeInterval = 2 * 60
    public static let retryFirst: TimeInterval = 60
    public static let retryMax: TimeInterval = 15 * 60

    public static func bannerAllowed(premium: Bool, unitID: String) -> Bool {
        !premium && !unitID.trimmingCharacters(in: .whitespaces).isEmpty
    }

    public static func interstitialDue(premium: Bool, unitID: String, now: Date, appStart: Date, lastShown: Date?) -> Bool {
        if premium || unitID.trimmingCharacters(in: .whitespaces).isEmpty { return false }
        if now.timeIntervalSince(appStart) < interstitialGrace { return false }
        guard let lastShown else { return true }
        return now.timeIntervalSince(lastShown) >= interstitialGap
    }

    public static func retryDelay(failures: Int) -> TimeInterval {
        if failures <= 1 { return retryFirst }
        let doubled = retryFirst * pow(2, Double(min(failures - 1, 10)))
        return min(doubled, retryMax)
    }

    /// An ad unit ID read from Info.plist. Unset build settings arrive as "" or a literal "$(...)".
    public static func unitID(_ raw: String?, fallback: String) -> String {
        guard let raw = raw?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else { return fallback }
        if raw.hasPrefix("$(") { return fallback }
        if raw == "none" { return "" }
        return raw
    }
}
