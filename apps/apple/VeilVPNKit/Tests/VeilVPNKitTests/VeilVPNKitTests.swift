import XCTest
@testable import VeilVPNKit

final class EconomicsTests: XCTestCase {
    func testTiersAndSplitMatchTheControlServer() {
        XCTAssertEqual(VeilEconomics.maxDay, 24, accuracy: 0.0001)
        XCTAssertEqual(VeilEconomics.tier(members: 0).name, "Launch")
        XCTAssertEqual(VeilEconomics.tier(members: 99_999).community, 50)
        XCTAssertEqual(VeilEconomics.tier(members: 100_000).name, "Growth")
        XCTAssertEqual(VeilEconomics.tier(members: 1_000_000).name, "Network")
        XCTAssertEqual(VeilEconomics.tier(members: 10_000_000).name, "Mass")
        let launch = VeilEconomics.split(members: 84_000, revenueUsd: 100)
        XCTAssertEqual(launch.percent.values.reduce(0, +), 100)
        XCTAssertEqual(launch.usd["community"]!, 50, accuracy: 0.0001)
        let growth = VeilEconomics.split(members: 100_000, revenueUsd: 100)
        XCTAssertEqual(growth.usd["community"]!, 55, accuracy: 0.0001)
        let share = VeilEconomics.memberShare(poolUsd: 50, myMinutes: 10, totalMinutes: 100, boost: 1)
        XCTAssertEqual(share.weight, 0.1, accuracy: 0.0001)
        XCTAssertEqual(share.usd, 5, accuracy: 0.0001)
        XCTAssertEqual(share.veil, 500, accuracy: 0.0001)
        let boosted = VeilEconomics.memberShare(poolUsd: 10, myMinutes: 1, totalMinutes: 1, boost: 1.25)
        XCTAssertEqual(boosted.veil, 1250, accuracy: 0.0001)
        XCTAssertEqual(VeilEconomics.memberShare(poolUsd: 10, myMinutes: 0, totalMinutes: 10, boost: 1).veil, 0)
    }

    func testEpochZeroIsNovember2026() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let start = calendar.date(from: DateComponents(timeZone: TimeZone(secondsFromGMT: 0), year: 2026, month: 11, day: 1))!
        XCTAssertEqual(VeilEconomics.epochNumber(at: start), 1)
        XCTAssertEqual(VeilEconomics.epochNumber(at: start.addingTimeInterval(86_400)), 2)
    }

    func testFormattingMatchesTheInterface() {
        XCTAssertEqual(VeilFormat.usd(0), "$0.00")
        XCTAssertEqual(VeilFormat.usd(0.5), "$0.500")
        XCTAssertEqual(VeilFormat.usd(50), "$50.00")
        XCTAssertEqual(VeilFormat.usd(1500), "$1,500")
        XCTAssertEqual(VeilFormat.hms(3661), "01:01:01")
        XCTAssertEqual(VeilFormat.megabytes(bytes: 1_500_000), "1.5 MB")
        XCTAssertEqual(VeilFormat.weightPercent(0), "0%")
        XCTAssertEqual(VeilFormat.weightPercent(0.00001), "<0.01%")
        XCTAssertEqual(VeilFormat.weightPercent(0.1), "10%")
        XCTAssertEqual(VeilFormat.plural(1, "view"), "1 view")
        XCTAssertEqual(VeilFormat.plural(2, "view"), "2 views")
        XCTAssertEqual(countryCode(from: "🇨🇭"), "CH")
        XCTAssertTrue(SolanaAddress.isValid("So11111111111111111111111111111111111111112"))
        XCTAssertFalse(SolanaAddress.isValid("0OIl"))
    }
}

final class WireGuardTests: XCTestCase {
    func testGeneratedKeyMatchesTheServerPattern() throws {
        let pair = try WireGuardKeyPair.generate()
        XCTAssertTrue(WireGuardKeyPair.isValid(pair.privateKey))
        XCTAssertTrue(WireGuardKeyPair.isValid(pair.publicKey))
        XCTAssertNotEqual(pair.privateKey, pair.publicKey)
        let again = try WireGuardKeyPair(base64Private: pair.privateKey)
        XCTAssertEqual(again.publicKey, pair.publicKey)
        XCTAssertThrowsError(try WireGuardKeyPair(base64Private: "not-a-key"))
    }

    func testConfigRoundTripAndDNSRequirement() throws {
        let pair = try WireGuardKeyPair.generate()
        let peer = String(repeating: "A", count: 43) + "="
        let text = """
        # VEIL
        [Interface]
        PrivateKey = \(pair.privateKey)
        Address = 10.66.0.2/32
        DNS = 10.66.0.1

        [Peer]
        PublicKey = \(peer)
        AllowedIPs = 0.0.0.0/0, ::/0
        Endpoint = zrh.example:51820
        PersistentKeepalive = 25
        """
        let config = try WireGuardConfig.parse(text)
        XCTAssertEqual(config.dns, ["10.66.0.1"])
        XCTAssertTrue(config.isFullTunnel)
        XCTAssertTrue(config.hasProtectedDNS)
        let again = try WireGuardConfig.parse(config.render())
        XCTAssertEqual(again.privateKey, pair.privateKey)
        XCTAssertEqual(again.peers.first?.endpoint, "zrh.example:51820")
        XCTAssertEqual(again.peers.first?.keepalive, 25)
        XCTAssertThrowsError(try WireGuardConfig.parse("[Interface]\nPrivateKey = \(pair.privateKey)\n[Peer]\nPublicKey = \(peer)\n")) { error in
            XCTAssertEqual(error as? WireGuardConfigError, .missingDNS)
        }
        XCTAssertThrowsError(try WireGuardConfig.parse(String(repeating: "a", count: WireGuardConfig.maxBytes + 1)))
    }

    func testControlObjectBecomesAFullTunnel() throws {
        let pair = try WireGuardKeyPair.generate()
        let peer = String(repeating: "B", count: 43) + "="
        let config = try WireGuardConfig.fromControl(
            privateKey: pair.privateKey, address: "10.66.4.2/32", dns: "10.66.0.1",
            peerPublicKey: peer, endpoint: "203.0.113.10:51820",
            allowedIPs: "0.0.0.0/0, ::/0", keepalive: 25
        )
        XCTAssertTrue(config.isFullTunnel)
        XCTAssertFalse(config.render().contains("PrivateKey = \(pair.publicKey)"))
        let file = try ManualSetup.wireGuardFile(city: "Zürich", privateKey: pair.privateKey, remote: WireGuardRemote(
            address: "10.66.4.2/32", dns: "10.66.0.1", peerPublicKey: peer,
            endpoint: "203.0.113.10:51820", allowedIPs: "0.0.0.0/0, ::/0", keepalive: 25
        ))
        XCTAssertEqual(file.filename, "veil-z-rich.conf")
        XCTAssertTrue(file.text.contains(pair.privateKey))
    }

    func testRuntimeCounters() {
        let dump = """
        public_key=aa
        rx_bytes=100
        tx_bytes=40
        last_handshake_time_sec=1700000000
        rx_bytes=5
        """
        let runtime = WireGuardRuntime.parse(dump)
        XCTAssertEqual(runtime.rx, 105)
        XCTAssertEqual(runtime.tx, 40)
        XCTAssertEqual(runtime.handshake, Date(timeIntervalSince1970: 1_700_000_000))
    }
}

final class StateMachineTests: XCTestCase {
    func testProtectedOnlyAfterAFreshHandshake() {
        var machine = TunnelStateMachine()
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        machine.beginConnect(server: "zrh", region: "eu", proto: "wireguard", tor: false, reconnect: false)
        XCTAssertEqual(machine.snapshot.state, .connecting)
        XCTAssertEqual(machine.observeWireGuard(handshake: nil, now: now, rx: 0, tx: 0), .connecting)
        let fresh = now.addingTimeInterval(-10)
        XCTAssertEqual(machine.observeWireGuard(handshake: fresh, now: now, rx: 10, tx: 4), .on)
        XCTAssertEqual(machine.snapshot.since, TunnelStateMachine.millis(now))
        XCTAssertEqual(machine.snapshot.rx, 10)
        let stale = now.addingTimeInterval(-180)
        XCTAssertEqual(machine.observeWireGuard(handshake: stale, now: now, rx: 10, tx: 4), .error)
        machine.disconnect()
        XCTAssertEqual(machine.snapshot.state, .off)
        XCTAssertEqual(machine.observeWireGuard(handshake: fresh, now: now, rx: 1, tx: 1), .off)
    }

    func testFirstFailureDropsAndRenewalStaysUp() {
        var machine = TunnelStateMachine()
        machine.beginConnect(server: "zrh", region: "eu", proto: "wireguard", tor: true, reconnect: false)
        machine.fail("server_offline", reconnect: false)
        XCTAssertEqual(machine.snapshot.state, .off)
        XCTAssertEqual(machine.snapshot.error, "server_offline")
        machine.beginConnect(server: "zrh", region: "eu", proto: "wireguard", tor: false, reconnect: false)
        _ = machine.observeWireGuard(handshake: Date(), now: Date(), rx: 1, tx: 1)
        machine.beginConnect(server: "ams", region: "eu", proto: "wireguard", tor: false, reconnect: true)
        XCTAssertEqual(machine.snapshot.state, .on)
        machine.fail("network_unreachable", reconnect: true)
        XCTAssertEqual(machine.snapshot.state, .error)
    }

    func testIKEv2UsesTheSystemSession() {
        var machine = TunnelStateMachine()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        machine.beginConnect(server: "fra", region: "eu", proto: "ikev2", tor: false, reconnect: false)
        XCTAssertEqual(machine.observeSession(up: false, now: now), .connecting)
        XCTAssertEqual(machine.observeSession(up: true, now: now), .on)
        XCTAssertEqual(machine.observeSession(up: false, now: now.addingTimeInterval(5)), .error)
    }

    func testSettingsFallbackAndOnDemand() {
        let settings = VeilSettings(json: Data("{\"proto\":\"openvpn\",\"kill\":false}".utf8))
        XCTAssertEqual(settings.tunnelProto, "wireguard")
        XCTAssertFalse(settings.kill)
        XCTAssertTrue(settings.block)
        let kill = OnDemandPolicy(connectOnLaunch: false, killSwitch: true)
        XCTAssertEqual(OnDemandPlanner.rules(kill), [OnDemandRule(action: "connect", interfaceMatch: "any")])
        XCTAssertTrue(OnDemandPlanner.includeAllNetworks(kill))
        XCTAssertTrue(OnDemandPlanner.enforceRoutes(kill))
        let idle = OnDemandPolicy(connectOnLaunch: false, killSwitch: false)
        XCTAssertTrue(OnDemandPlanner.rules(idle).isEmpty)
        XCTAssertFalse(OnDemandPlanner.includeAllNetworks(idle))
        let launch = OnDemandPolicy(connectOnLaunch: true, killSwitch: false)
        XCTAssertEqual(OnDemandPlanner.rules(launch).count, 1)
        XCTAssertFalse(OnDemandPlanner.includeAllNetworks(launch))
    }

    func testDNSNeverFallsBackToTheSystem() {
        let policy = DNSPolicy.protected(servers: ["10.66.0.1"])
        XCTAssertTrue(policy.isSafe)
        XCTAssertFalse(policy.systemFallback)
        XCTAssertTrue(policy.matchAllDomains)
        XCTAssertEqual(policy.servers, ["10.66.0.1"])
        XCTAssertFalse(DNSPolicy.protected(servers: []).isSafe)
        XCTAssertEqual(VeilBrand.ink, 0x000000)
        XCTAssertEqual(VeilBrand.paper, 0xFFFFFF)
        XCTAssertEqual(VeilBrand.warn, 0xB42318)
        XCTAssertEqual(VeilBrand.fontName, "Helvetica Neue")
    }

    func testAlertThrottleAndCopy() {
        let now = Date()
        XCTAssertTrue(AlertThrottle.shouldFire(lastID: nil, lastAt: nil, id: "wifi", now: now))
        XCTAssertFalse(AlertThrottle.shouldFire(lastID: "wifi", lastAt: now, id: "wifi", now: now.addingTimeInterval(10)))
        XCTAssertTrue(AlertThrottle.shouldFire(lastID: "wifi", lastAt: now, id: "wifi", now: now.addingTimeInterval(15 * 60)))
        XCTAssertEqual(VeilCopy.networkLine(type: "wifi", risk: "none", protected: true), "This Wi-Fi: protected")
        XCTAssertEqual(VeilCopy.networkLine(type: "cellular", risk: "none", protected: false), "Mobile data: not protected")
        XCTAssertEqual(VeilCopy.alert(risk: "open").title, "Unsafe Wi-Fi: not protected")
        XCTAssertEqual(VeilCopy.statusWord(.on), "Protected.")
        XCTAssertEqual(VeilCopy.ipLine(state: .error, tor: false, killSwitch: true), "Traffic held")
        XCTAssertEqual(ManualSetup.deviceModes(vless: true, shadowsocks: false, webSocket: true).map(\.id), ["wireguard", "openvpn", "ikev2", "vless", "vless-ws"])
    }
}

final class ControlAndCumulusTests: XCTestCase {
    func testConnectParsesWireGuardAndDoesNotSendThePrivateKey() async throws {
        let pair = try WireGuardKeyPair.generate()
        let peer = String(repeating: "C", count: 43) + "="
        let payload = """
        {"mode":"wireguard","exp":1700000000000,"tor":false,"block":true,"manual":false,"server":{"id":"zrh","city":"Zürich","country":"Switzerland","flag":"🇨🇭","region":"eu","load":12,"online":true,"modes":["wireguard","ikev2"],"tor":true},"wireguard":{"address":"10.66.0.2/32","dns":"10.66.0.1","peerPublicKey":"\(peer)","endpoint":"203.0.113.8:51820","allowedIps":"0.0.0.0/0, ::/0","keepalive":25}}
        """.data(using: .utf8)!
        let transport = ScriptedTransport { request in
            // JSONEncoder on Linux writes "/" as an escaped slash, and base64 keys can contain "/".
            let body = (request.body.flatMap { String(data: $0, encoding: .utf8) } ?? "").replacingOccurrences(of: "\\/", with: "/")
            if request.url.path.hasSuffix("/v1/session") {
                return HTTPResponse(status: 200, body: Data("{\"token\":\"sid.secret\"}".utf8))
            }
            XCTAssertFalse(body.contains(pair.privateKey))
            XCTAssertTrue(body.contains(pair.publicKey))
            XCTAssertEqual(request.headers["x-veil-platform"], "ios")
            XCTAssertEqual(request.headers["authorization"], "Bearer sid.secret")
            return HTTPResponse(status: 200, body: payload)
        }
        let device = DeviceIdentity(id: DeviceIdentity.randomID(), platform: "ios", integrity: "")
        XCTAssertTrue(DeviceIdentity.isAcceptableID(device.id))
        let client = ControlClient(baseURL: URL(string: "https://api.infinitumveilvpn.app")!, transport: transport, device: device)
        let result = try await client.connect(server: "zrh", mode: "wireguard", publicKey: pair.publicKey, tor: false, block: true, manual: false)
        XCTAssertEqual(result.server.city, "Zürich")
        XCTAssertEqual(result.wireguard?.dns, "10.66.0.1")
        XCTAssertEqual(result.wireguard?.allowedIPs, "0.0.0.0/0, ::/0")
        XCTAssertNil(result.setup)
    }

    func testUnauthorizedRefreshesTheSessionOnce() async throws {
        let transport = ScriptedTransport { request in
            if request.url.path.hasSuffix("/v1/session") {
                return HTTPResponse(status: 200, body: Data("{\"token\":\"new.token\"}".utf8))
            }
            if request.headers["authorization"] == "Bearer old.token" {
                return HTTPResponse(status: 401, body: Data("{\"error\":\"unauthorized\"}".utf8))
            }
            return HTTPResponse(status: 200, body: Data("{\"servers\":[{\"id\":\"ams\",\"city\":\"Amsterdam\",\"country\":\"Netherlands\",\"flag\":\"🇳🇱\",\"region\":\"eu\",\"load\":1,\"online\":false,\"modes\":[\"wireguard\"],\"tor\":false}]}".utf8))
        }
        let client = ControlClient(
            baseURL: URL(string: "https://api.infinitumveilvpn.app")!,
            transport: transport,
            device: DeviceIdentity(id: "device-id-1234567890", platform: "macos", integrity: "debuggable"),
            token: "old.token"
        )
        let servers = try await client.servers()
        XCTAssertEqual(servers.first?.id, "ams")
        XCTAssertFalse(servers[0].online)
        let token = await client.currentToken()
        XCTAssertEqual(token, "new.token")
    }

    func testAPIErrorsAndAccount() async throws {
        let transport = ScriptedTransport { request in
            if request.url.path.hasSuffix("/v1/session") {
                return HTTPResponse(status: 200, body: Data("{\"token\":\"a.b\"}".utf8))
            }
            if request.url.path.hasSuffix("/wallet") {
                return HTTPResponse(status: 400, body: Data("{\"error\":\"bad_solana_address\"}".utf8))
            }
            return HTTPResponse(status: 200, body: Data("{\"today\":{\"minutes\":3,\"veil\":0.3,\"maxMinutes\":240},\"pending\":1.2,\"claimable\":0.9,\"lifetime\":4,\"wallet\":null,\"hold\":\"device_limit\"}".utf8))
        }
        let client = ControlClient(baseURL: VeilBrand.controlURL, transport: transport, device: DeviceIdentity(id: "device-id-1234567890", platform: "ios", integrity: ""))
        let account = try await client.me()
        XCTAssertEqual(account.todayVeil, 0.3, accuracy: 0.0001)
        XCTAssertEqual(VeilCopy.hold(account.hold), "Rewards paused: another account on this device already earned today.")
        do {
            _ = try await client.wallet("nope")
            XCTFail("expected a wallet error")
        } catch let error as VeilAPIError {
            XCTAssertEqual(error.code, "bad_solana_address")
            XCTAssertEqual(VeilCopy.error(error.code), "That is not a valid Solana address")
        }
    }

    func testDeleteAccountAsksTheServerThenForgetsTheSession() async throws {
        let requests = Box<[HTTPRequest]>([])
        let transport = ScriptedTransport { request in
            requests.value.append(request)
            if request.url.path.hasSuffix("/v1/session") { return HTTPResponse(status: 200, body: Data("{\"token\":\"a.b\"}".utf8)) }
            return HTTPResponse(status: 200, body: Data("{\"ok\":true,\"deleted\":1}".utf8))
        }
        let client = ControlClient(baseURL: VeilBrand.controlURL, transport: transport, device: DeviceIdentity(id: "device-id-1234567890", platform: "ios", integrity: ""))
        try await client.deleteAccount()
        let delete = try XCTUnwrap(requests.value.last)
        XCTAssertTrue(delete.url.path.hasSuffix("/v1/account/delete"))
        XCTAssertEqual(delete.method, "POST")
        XCTAssertTrue(String(decoding: delete.body ?? Data(), as: UTF8.self).contains("\"confirm\":true"))
        let token = await client.currentToken()
        XCTAssertNil(token)
        XCTAssertEqual(VeilBrand.deleteAccountURL.absoluteString, "https://infinitumveilvpn.app/account/delete")
    }

    func testCumulusPKCERejectsAMismatchedState() throws {
        let began = CumulusID.begin(redirect: "veilvpn://cumulus-id")
        XCTAssertEqual(began.authorize.host, "mail.cumuluscloud.app")
        XCTAssertTrue(began.authorize.path.contains("/api/id/authorize"))
        let items = URLComponents(url: began.authorize, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(items.first { $0.name == "code_challenge_method" }?.value, "S256")
        XCTAssertEqual(items.first { $0.name == "client_id" }?.value, "veil-vpn")
        XCTAssertEqual(items.first { $0.name == "code_challenge" }?.value, CumulusID.challenge(verifier: began.pending.verifier))
        let codeURL = URL(string: "veilvpn://cumulus-id?code=abc&state=\(began.pending.state)")!
        guard case .code(let code, let state) = CumulusID.parse(url: codeURL) else { return XCTFail("code") }
        XCTAssertEqual(code, "abc")
        XCTAssertEqual(state, began.pending.state)
        let redeem = CumulusID.redeemURL(pending: began.pending, code: code)
        XCTAssertTrue(redeem.path.contains("/api/id/redeem"))
        let profile = Base64URL.encode(Data("{\"email\":\"a@example.com\",\"cid\":\"c1\"}".utf8))
        let good = URL(string: "veilvpn://cumulus-id#cid_token=tok&profile=\(profile)&state=\(began.pending.state)&expires_in=60")!
        let session = try XCTUnwrap(try CumulusID.accept(callback: CumulusID.parse(url: good), pending: began.pending))
        XCTAssertEqual(session.profile.email, "a@example.com")
        XCTAssertEqual(session.token, "tok")
        let bad = URL(string: "veilvpn://cumulus-id#cid_token=tok&profile=\(profile)&state=other&expires_in=60")!
        XCTAssertThrowsError(try CumulusID.accept(callback: CumulusID.parse(url: bad), pending: began.pending)) { error in
            XCTAssertEqual(error as? CumulusID.Failure, .stateMismatch)
        }
    }

    func testDeviceModesStayHiddenUntilSwitchesAreOn() {
        XCTAssertEqual(ManualSetup.deviceModes(vless: false, shadowsocks: false, webSocket: true).count, 3)
        XCTAssertEqual(DeviceIdentity.integrityList(simulator: true, debuggable: true), "emulator,debuggable")
        XCTAssertEqual(DeviceIdentity.integrityList(simulator: false, debuggable: false), "")
    }
}

private final class ScriptedTransport: HTTPTransport, @unchecked Sendable {
    var handler: (HTTPRequest) -> HTTPResponse
    init(_ handler: @escaping (HTTPRequest) -> HTTPResponse) { self.handler = handler }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { handler(request) }
}

final class AdMobPolicyTests: XCTestCase {
    let unit = AdMobTestIDs.interstitial
    let start = Date(timeIntervalSince1970: 1_000_000)

    func testPremiumMembersGetNoAdMobAds() {
        XCTAssertTrue(AdMobPolicy.bannerAllowed(premium: false, unitID: AdMobTestIDs.banner))
        XCTAssertFalse(AdMobPolicy.bannerAllowed(premium: true, unitID: AdMobTestIDs.banner))
        XCTAssertFalse(AdMobPolicy.interstitialDue(premium: true, unitID: unit, now: start.addingTimeInterval(3600), appStart: start, lastShown: nil))
    }

    func testBlankUnitTurnsTheFormatOff() {
        XCTAssertFalse(AdMobPolicy.bannerAllowed(premium: false, unitID: " "))
        XCTAssertFalse(AdMobPolicy.interstitialDue(premium: false, unitID: "", now: start.addingTimeInterval(3600), appStart: start, lastShown: nil))
    }

    func testInterstitialWaitsForTheGraceAndTheGap() {
        let later = start.addingTimeInterval(AdMobPolicy.interstitialGrace)
        XCTAssertFalse(AdMobPolicy.interstitialDue(premium: false, unitID: unit, now: later.addingTimeInterval(-1), appStart: start, lastShown: nil))
        XCTAssertTrue(AdMobPolicy.interstitialDue(premium: false, unitID: unit, now: later, appStart: start, lastShown: nil))
        let shown = later.addingTimeInterval(5)
        XCTAssertFalse(AdMobPolicy.interstitialDue(premium: false, unitID: unit, now: shown.addingTimeInterval(AdMobPolicy.interstitialGap - 1), appStart: start, lastShown: shown))
        XCTAssertTrue(AdMobPolicy.interstitialDue(premium: false, unitID: unit, now: shown.addingTimeInterval(AdMobPolicy.interstitialGap), appStart: start, lastShown: shown))
    }

    func testRetriesBackOffToFifteenMinutes() {
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 0), 60)
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 1), 60)
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 2), 120)
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 4), 480)
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 5), AdMobPolicy.retryMax)
        XCTAssertEqual(AdMobPolicy.retryDelay(failures: 500), AdMobPolicy.retryMax)
    }

    func testUnitIDsFromInfoPlistFallBackToTestIDs() {
        XCTAssertEqual(AdMobPolicy.unitID(nil, fallback: AdMobTestIDs.banner), AdMobTestIDs.banner)
        XCTAssertEqual(AdMobPolicy.unitID("", fallback: AdMobTestIDs.banner), AdMobTestIDs.banner)
        XCTAssertEqual(AdMobPolicy.unitID("$(VEIL_ADMOB_BANNER_ID)", fallback: AdMobTestIDs.banner), AdMobTestIDs.banner)
        XCTAssertEqual(AdMobPolicy.unitID("none", fallback: AdMobTestIDs.banner), "")
        XCTAssertEqual(AdMobPolicy.unitID(" ca-app-pub-1/2 ", fallback: AdMobTestIDs.banner), "ca-app-pub-1/2")
        XCTAssertTrue(AdMobTestIDs.isTest(AdMobTestIDs.app))
        XCTAssertTrue(AdMobTestIDs.isTest("ca-app-pub-3940256099942544/1033173712"))
        XCTAssertFalse(AdMobTestIDs.isTest("ca-app-pub-1234567890123456/1234567890"))
    }

    func testPremiumIsDecodedFromServerAnswers() throws {
        let me = try VeilDecoder.account(from: Data(#"{"today":{"minutes":3},"premium":true}"#.utf8))
        XCTAssertTrue(me.premium)
        let free = try VeilDecoder.account(from: Data(#"{"today":{"minutes":3}}"#.utf8))
        XCTAssertFalse(free.premium)
        XCTAssertThrowsError(try VeilDecoder.ad(from: Data(#"{"premium":true}"#.utf8))) { error in
            XCTAssertEqual(error as? VeilAPIError, VeilAPIError("premium_no_ads"))
        }
        let ad = try VeilDecoder.ad(from: Data(#"{"id":"a1","mark":"M","title":"T","body":"B"}"#.utf8))
        XCTAssertEqual(ad.id, "a1")
    }
}

private final class Box<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

final class HRVSTUsageTests: XCTestCase {
    private func json(_ request: HTTPRequest) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: request.body ?? Data())) as? [String: Any] ?? [:]
    }

    func testCleanFollowsTheOfficialCollector() {
        XCTAssertTrue(HRVSTUsage.isEventName("connect"))
        XCTAssertFalse(HRVSTUsage.isEventName("Connect"))
        XCTAssertFalse(HRVSTUsage.isEventName("1x"))
        XCTAssertTrue(HRVSTUsage.isBlocked("email"))
        XCTAssertTrue(HRVSTUsage.isBlocked("home_ip"))
        XCTAssertTrue(HRVSTUsage.isBlocked("homeaddress"))
        XCTAssertFalse(HRVSTUsage.isBlocked("protocol"))
        let cleaned = HRVSTUsage.clean([
            "protocol": .text("wireguard"),
            "email": .text("a@b.c"),
            "long": .text(String(repeating: "x", count: 81)),
            "Bad": .bool(true),
            "nan": .number(.nan),
        ])
        XCTAssertEqual(cleaned, ["protocol": .text("wireguard")])
        XCTAssertNil(HRVSTUsage.clean(["email": .text("x")]))
    }

    func testVeilAllowlistDropsEverythingElse() {
        XCTAssertNil(VeilUsage.props("visited_site", ["host": .text("example.com")]))
        XCTAssertEqual(VeilUsage.props("connect", ["protocol": .text("wireguard"), "tor": .bool(true), "server": .text("ams")]),
                       ["protocol": .text("wireguard"), "tor": .bool(true)])
        XCTAssertEqual(VeilUsage.props("connect", ["protocol": .text("10.0.0.1")]), [:])
        XCTAssertEqual(VeilUsage.props("disconnect", ["minutes": .number(9_999)]), ["minutes": .number(1440)])
        XCTAssertEqual(VeilUsage.props("connect_failed", ["reason": .text("Has Spaces")]), [:])
        XCTAssertEqual(VeilUsage.props("setting", ["key": .text("kill"), "value": .text("free text")]), ["key": .text("kill")])
        XCTAssertEqual(VeilUsage.props("app_open", ["surface": .text("ios")]), ["surface": .text("ios")])
        XCTAssertEqual(VeilUsage.props("screen.view", ["route": .text("/servers"), "from": .text("/connect")]),
                       ["route": .text("/servers"), "from": .text("/connect")])
        XCTAssertEqual(VeilUsage.props("screen.view", ["route": .text("/packets/pk_9f3a"), "from": .text("connect")]), [:])
        XCTAssertEqual(VeilUsage.screens, ["connect", "servers", "earn", "revenue", "settings"])
    }

    func testEndpointNeedsHTTPS() {
        XCTAssertNil(VeilUsage.endpoint(nil))
        XCTAssertNil(VeilUsage.endpoint(""))
        XCTAssertNil(VeilUsage.endpoint("http://hrvst.example"))
        XCTAssertEqual(VeilUsage.endpoint("https://hrvst.example/")?.absoluteString, "https://hrvst.example/v1/usage")
    }

    func testNothingIsSentWithoutACumulusToken() async {
        let calls = Box(0)
        let transport = ScriptedTransport { _ in calls.value += 1; return HTTPResponse(status: 200, body: Data("{}".utf8)) }
        let usage = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: transport, token: { nil })
        await usage.trackVeil("connect", ["protocol": .text("wireguard")])
        await usage.flush()
        let waiting = await usage.waiting
        XCTAssertEqual(calls.value, 0)
        // Signed out, nothing is recorded at all (privacy policy section 04), so nothing waits for a later sign-in.
        XCTAssertEqual(waiting, 0)
    }

    func testRecordThenEventsWithBearerToken() async {
        let requests = Box<[HTTPRequest]>([])
        let transport = ScriptedTransport { request in requests.value.append(request); return HTTPResponse(status: 200, body: Data("{}".utf8)) }
        let usage = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage/")!, transport: transport, token: { "cid.token" })
        await usage.trackVeil("connect", ["protocol": .text("ikev2"), "block": .bool(true)])
        await usage.flush()
        let paths = requests.value.map(\.url.absoluteString)
        XCTAssertEqual(paths.first, "https://hrvst.example/v1/usage/consents")
        XCTAssertTrue(paths.contains("https://hrvst.example/v1/usage/events"))
        XCTAssertTrue(requests.value.allSatisfy { $0.headers["authorization"] == "Bearer cid.token" && $0.method == "POST" })
        let body = json(requests.value.first { $0.url.path.hasSuffix("/events") }!)
        XCTAssertEqual(body["app"] as? String, "veil-vpn")
        let events = body["events"] as? [[String: Any]] ?? []
        XCTAssertEqual(events.count, 1)
        XCTAssertEqual(events.first?["name"] as? String, "connect")
        XCTAssertEqual((events.first?["props"] as? [String: Any])?["protocol"] as? String, "ikev2")
        let eid = events.first?["eid"] as? String ?? ""
        XCTAssertNotNil(eid.range(of: "^[A-Za-z0-9_-]{8,40}$", options: .regularExpression), eid)
        XCTAssertNotEqual(HRVSTUsage.eventID(), HRVSTUsage.eventID())
        let waiting = await usage.waiting
        XCTAssertEqual(waiting, 0)
    }

    func testFailedBatchIsKeptAndMalformedBatchIsDropped() async {
        let status = Box(503)
        let transport = ScriptedTransport { request in
            request.url.path.hasSuffix("/consents") ? HTTPResponse(status: 200, body: Data("{}".utf8)) : HTTPResponse(status: status.value, body: Data())
        }
        let usage = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: transport, token: { "t" })
        await usage.trackVeil("sign_in")
        await usage.flush()
        var waiting = await usage.waiting
        XCTAssertEqual(waiting, 1)
        status.value = 400
        await usage.flush()
        waiting = await usage.waiting
        XCTAssertEqual(waiting, 0)
    }

    func testQueueHoldsAtMostOneHundred() async {
        let transport = ScriptedTransport { _ in HTTPResponse(status: 200, body: Data()) }
        let usage = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: transport, token: { nil })
        for _ in 0..<130 { await usage.track("pass_unlocked") }
        let waiting = await usage.waiting
        XCTAssertEqual(waiting, 100)
        await usage.clear()
        let cleared = await usage.waiting
        XCTAssertEqual(cleared, 0)
    }

    private final class MemoryStore: HRVSTQueueStore, @unchecked Sendable {
        var data: Data?
        func load() -> Data? { data }
        func save(_ data: Data?) { self.data = data }
    }

    private static let ownerA = String(repeating: "a", count: 64)
    private static let ownerB = String(repeating: "b", count: 64)

    func testUnsentEventsWaitOnTheDeviceAndGoToTheSamePersonWithTheSameIds() async {
        let store = MemoryStore()
        let down = ScriptedTransport { _ in HTTPResponse(status: 503, body: Data()) }
        let first = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: down, token: { "t" },
                               store: store, owner: { Self.ownerA })
        await first.trackVeil("connect", ["protocol": .text("wireguard")])
        await first.flush()
        let saved = store.data.flatMap { try? JSONDecoder().decode(HRVSTUsage.Saved.self, from: $0) }
        XCTAssertEqual(saved?.owner, Self.ownerA)
        XCTAssertEqual(saved?.events.map(\.name), ["connect"])
        XCTAssertFalse(String(decoding: store.data ?? Data(), as: UTF8.self).contains("\"t\""))   // never the token

        let requests = Box<[HTTPRequest]>([])
        let up = ScriptedTransport { request in requests.value.append(request); return HTTPResponse(status: 200, body: Data("{}".utf8)) }
        let second = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: up, token: { "t" },
                                store: store, owner: { Self.ownerA })
        await second.flush()
        let sent = requests.value.first { $0.url.path.hasSuffix("/events") }.map(json)
        let events = sent?["events"] as? [[String: Any]] ?? []
        XCTAssertEqual(events.first?["eid"] as? String, saved?.events.first?.eid)
        XCTAssertNil(store.data)   // nothing left waiting once sent
    }

    func testAnotherPersonNeverGetsWhatWaited() async {
        let store = MemoryStore()
        let down = ScriptedTransport { _ in HTTPResponse(status: 503, body: Data()) }
        let first = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: down, token: { "t" },
                               store: store, owner: { Self.ownerA })
        await first.trackVeil("connect")
        await first.flush()
        XCTAssertNotNil(store.data)

        let requests = Box<[HTTPRequest]>([])
        let up = ScriptedTransport { request in requests.value.append(request); return HTTPResponse(status: 200, body: Data("{}".utf8)) }
        let second = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: up, token: { "t2" },
                                store: store, owner: { Self.ownerB })
        await second.flush()
        XCTAssertFalse(requests.value.contains { $0.url.path.hasSuffix("/events") })
        XCTAssertNil(store.data)
    }

    func testNothingIsKeptOnTheDeviceWithoutAnOwner() async {
        let store = MemoryStore()
        let down = ScriptedTransport { _ in HTTPResponse(status: 503, body: Data()) }
        let usage = HRVSTUsage(app: "veil-vpn", endpoint: URL(string: "https://hrvst.example/v1/usage")!, transport: down, token: { "t" }, store: store)
        await usage.trackVeil("connect")
        await usage.flush()
        XCTAssertNil(store.data)
    }
}
