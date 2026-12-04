import SwiftUI
import VeilVPNKit
#if os(iOS) && canImport(GoogleMobileAds)
import AppTrackingTransparency
import GoogleMobileAds
import UIKit
#if canImport(UserMessagingPlatform)
import UserMessagingPlatform
#endif
#endif

/// Google AdMob on iOS: a 320x50 banner under the Sponsored line on Connect, and an interstitial at a
/// natural break (after the person turns VEIL off). Same rules as the Android app, kept in
/// `AdMobPolicy`. VEIL Premium members get neither. Consent comes first through Google's User Messaging
/// Platform (EEA, UK, Switzerland); if that service is unreachable, ads are requested non-personalized.
///
/// IDs come from Info.plist (`GADApplicationIdentifier`, `VEILAdmobBannerID`, `VEILAdmobInterstitialID`),
/// set from `VEIL_ADMOB_*` in `Config/Shared.xcconfig`. Those are Google's official TEST IDs until VEIL
/// VPN's own AdMob app exists. On macOS, and in a build without the Google package, this is a no-op.
@MainActor
final class AdMobAds {
    static let shared = AdMobAds()

    let bannerID: String
    let interstitialID: String
    private(set) var premium = UserDefaults.standard.bool(forKey: "veil-premium")
    private let appStart = Date()
    private var lastInterstitial: Date?
    private var started = false
    var enabled: Bool { !CommandLine.arguments.contains("-veil-ui-test") }

    private init() {
        let info = Bundle.main.infoDictionary ?? [:]
        bannerID = AdMobPolicy.unitID(info["VEILAdmobBannerID"] as? String, fallback: AdMobTestIDs.banner)
        interstitialID = AdMobPolicy.unitID(info["VEILAdmobInterstitialID"] as? String, fallback: AdMobTestIDs.interstitial)
    }

    func setPremium(_ value: Bool) {
        guard value != premium else { return }
        premium = value
        UserDefaults.standard.set(value, forKey: "veil-premium")
        #if os(iOS) && canImport(GoogleMobileAds)
        if value { interstitial = nil } else { loadInterstitial() }
        #endif
    }

    func start() {
        guard enabled, !started else { return }
        started = true
        #if os(iOS) && canImport(GoogleMobileAds)
        requestTrackingThenConsent()
        #endif
    }

    /// After the person turned VEIL off.
    func naturalBreak() {
        #if os(iOS) && canImport(GoogleMobileAds)
        guard let ad = interstitial else { loadInterstitial(); return }
        let now = Date()
        guard AdMobPolicy.interstitialDue(premium: premium, unitID: interstitialID, now: now, appStart: appStart, lastShown: lastInterstitial),
              let root = Self.topController() else { return }
        lastInterstitial = now
        interstitial = nil
        ad.fullScreenContentDelegate = fullScreen
        ad.present(from: root)
        #endif
    }

    #if os(iOS) && canImport(GoogleMobileAds)
    private(set) var sdkReady = false
    private var npa = false
    private var interstitial: InterstitialAd?
    private var interstitialLoading = false
    private var interstitialFailures = 0
    private lazy var fullScreen = FullScreenDelegate { [weak self] in self?.loadInterstitial() }

    /// App Tracking Transparency comes before any ad request (App Store 5.1.2): the system asks once, while
    /// the app is in front. Without permission, ads are requested non-personalized (`npa`), which does not
    /// use the advertising identifier for tracking.
    private func requestTrackingThenConsent() {
        guard ATTrackingManager.trackingAuthorizationStatus == .notDetermined else { requestConsentThenStart(); return }
        let ask = { [weak self] in
            ATTrackingManager.requestTrackingAuthorization { _ in
                Task { @MainActor in self?.requestConsentThenStart() }
            }
        }
        if UIApplication.shared.applicationState == .active { ask(); return }
        var token: NSObjectProtocol?
        token = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            if let token { NotificationCenter.default.removeObserver(token) }
            ask()
        }
    }

    private func requestConsentThenStart() {
        if ATTrackingManager.trackingAuthorizationStatus != .authorized { npa = true }
        #if canImport(UserMessagingPlatform)
        let consent = ConsentInformation.shared
        consent.requestConsentInfoUpdate(with: RequestParameters()) { [weak self] error in
            Task { @MainActor in
                guard let self else { return }
                if error != nil {
                    // Google's consent service is blocked on some networks: non-personalized ads only.
                    if !consent.canRequestAds { self.npa = true }
                    self.startSDK()
                    return
                }
                ConsentForm.loadAndPresentIfRequired(from: Self.topController()) { _ in
                    Task { @MainActor in if consent.canRequestAds { self.startSDK() } }
                }
            }
        }
        if consent.canRequestAds { startSDK() }
        #else
        startSDK()
        #endif
    }

    private func startSDK() {
        guard !sdkReady else { return }
        sdkReady = true
        MobileAds.shared.start(completionHandler: nil)
        loadInterstitial()
        NotificationCenter.default.post(name: .veilAdMobReady, object: nil)
    }

    func request() -> Request {
        let request = Request()
        if npa {
            let extras = Extras()
            extras.additionalParameters = ["npa": "1"]
            request.register(extras)
        }
        return request
    }

    private func loadInterstitial() {
        guard sdkReady, !premium, !interstitialLoading, interstitial == nil, !interstitialID.isEmpty else { return }
        interstitialLoading = true
        InterstitialAd.load(with: interstitialID, request: request()) { [weak self] ad, error in
            Task { @MainActor in
                guard let self else { return }
                self.interstitialLoading = false
                if let ad, !self.premium {
                    self.interstitialFailures = 0
                    self.interstitial = ad
                } else if error != nil {
                    self.interstitialFailures += 1
                    let wait = AdMobPolicy.retryDelay(failures: self.interstitialFailures)
                    try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                    self.loadInterstitial()
                }
            }
        }
    }

    static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var top = scenes.flatMap(\.windows).first(where: \.isKeyWindow)?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }
    #endif
}

extension Notification.Name {
    static let veilAdMobReady = Notification.Name("veil.admob.ready")
}

/// The AdMob banner for the existing Sponsored block. Takes no space until an ad has loaded,
/// and none at all for Premium members, on macOS, or without the Google package.
struct AdMobBannerSlot: View {
    var premium: Bool
    @State private var loaded = false

    var body: some View {
        #if os(iOS) && canImport(GoogleMobileAds)
        if AdMobPolicy.bannerAllowed(premium: premium, unitID: AdMobAds.shared.bannerID), AdMobAds.shared.enabled {
            BannerHost(unitID: AdMobAds.shared.bannerID, loaded: $loaded)
                .frame(width: 320, height: loaded ? 50 : 0)
                .clipped()
                .accessibilityIdentifier("admob-banner")
        }
        #else
        EmptyView()
        #endif
    }
}

#if os(iOS) && canImport(GoogleMobileAds)
private final class FullScreenDelegate: NSObject, FullScreenContentDelegate {
    let reload: @MainActor () -> Void
    init(reload: @escaping @MainActor () -> Void) { self.reload = reload }
    func adDidDismissFullScreenContent(_ ad: FullScreenPresentingAd) { Task { @MainActor in reload() } }
    func ad(_ ad: FullScreenPresentingAd, didFailToPresentFullScreenContentWithError error: Error) { Task { @MainActor in reload() } }
}

private struct BannerHost: UIViewRepresentable {
    let unitID: String
    @Binding var loaded: Bool

    func makeCoordinator() -> Coordinator { Coordinator(loaded: $loaded) }

    func makeUIView(context: Context) -> BannerView {
        let banner = BannerView(adSize: AdSizeBanner)
        banner.adUnitID = unitID
        banner.delegate = context.coordinator
        context.coordinator.banner = banner
        context.coordinator.loadWhenReady()
        return banner
    }

    func updateUIView(_ banner: BannerView, context: Context) {
        if banner.rootViewController == nil { banner.rootViewController = AdMobAds.topController() }
    }

    static func dismantleUIView(_ banner: BannerView, coordinator: Coordinator) { coordinator.stop() }

    @MainActor
    final class Coordinator: NSObject, BannerViewDelegate {
        @Binding var loaded: Bool
        weak var banner: BannerView?
        private var failures = 0
        private var ready: NSObjectProtocol?
        private var retry: Task<Void, Never>?

        init(loaded: Binding<Bool>) { _loaded = loaded }

        func loadWhenReady() {
            if AdMobAds.shared.sdkReady { load(); return }
            ready = NotificationCenter.default.addObserver(forName: .veilAdMobReady, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.load() }
            }
        }

        func load() {
            guard let banner, !AdMobAds.shared.premium else { return }
            if banner.rootViewController == nil { banner.rootViewController = AdMobAds.topController() }
            banner.load(AdMobAds.shared.request())
        }

        func stop() {
            retry?.cancel()
            if let ready { NotificationCenter.default.removeObserver(ready) }
        }

        nonisolated func bannerViewDidReceiveAd(_ bannerView: BannerView) {
            Task { @MainActor in self.failures = 0; self.loaded = true }
        }

        nonisolated func bannerView(_ bannerView: BannerView, didFailToReceiveAdWithError error: Error) {
            Task { @MainActor in
                self.loaded = false
                self.failures += 1
                let wait = AdMobPolicy.retryDelay(failures: self.failures)
                self.retry = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                    if !Task.isCancelled { self?.load() }
                }
            }
        }
    }
}
#endif
