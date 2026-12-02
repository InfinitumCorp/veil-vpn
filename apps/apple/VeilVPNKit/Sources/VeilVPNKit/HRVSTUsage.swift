import Foundation

/// HRVST usage collection for the native VEIL VPN app (iOS / macOS).
///
/// HRVST's official collector (`src/collector/hrvst-usage.js`) is JavaScript, and this app is native,
/// so this is a line-for-line port of that collector onto the same HRVST HTTP API (HRVST README,
/// "Usage collection"): `POST {endpoint}/consents { app }` creates the collection record and
/// `POST {endpoint}/events { app, events: [{ name, at, eid, props }] }` sends up to 100 events.
/// Same rules as the collector: event names `^[a-z][a-z0-9_.:-]{0,63}$`, at most 8 props, identity and
/// location keys dropped, strings over 80 characters dropped, at most 100 events waiting, flush at 20
/// or after 15 s, retry after 30 s, a batch the server calls malformed (400 / 413) is dropped.
/// Nothing is sent without the person's Cumulus ID token.
public actor HRVSTUsage {
    public static let flushAfter: TimeInterval = 15
    public static let retryAfter: TimeInterval = 30
    public static let flushAt = 20
    public static let maxQueue = 100

    static let blockedWords: [String] = [
        "email", "mail", "phone", "tel", "name", "address", "addr", "ip", "lat", "lng", "lon", "latitude", "longitude",
        "geo", "location", "loc", "gps", "device", "ua", "useragent", "agent", "token", "password", "pass", "card",
        "cid", "user", "userid", "uid", "id", "account", "session", "cookie", "fingerprint", "imei", "mac", "serial",
    ]
    static let blockedInside = blockedWords.filter { $0.count >= 4 }

    public enum Value: Equatable, Sendable {
        case bool(Bool)
        case number(Double)
        case text(String)
        var json: Any {
            switch self {
            case .bool(let b): return b
            case .number(let n): return n
            case .text(let s): return s
            }
        }
    }

    public struct Event: Equatable, Sendable {
        public var name: String
        public var at: String
        public var props: [String: Value]?
        /// Random id for the server's duplicate check (a batch re-sent after a lost reply is not counted
        /// twice). Not tied to the person or the device. Empty: not sent.
        public var eid: String = ""
    }

    private let app: String
    private let endpoint: URL
    private let transport: HTTPTransport
    private let token: @Sendable () -> String?
    private let now: @Sendable () -> Date
    private(set) var queue: [Event] = []
    private var recorded = false
    private var recordFailedAt: Date?
    private var sendFailedAt: Date?
    private var scheduled: Task<Void, Never>?

    public init(app: String, endpoint: URL, transport: HTTPTransport, token: @escaping @Sendable () -> String?, now: @escaping @Sendable () -> Date = { Date() }) {
        self.app = app
        var raw = endpoint.absoluteString
        while raw.hasSuffix("/") { raw.removeLast() }
        self.endpoint = URL(string: raw) ?? endpoint
        self.transport = transport
        self.token = token
        self.now = now
    }

    static func isEventName(_ name: String) -> Bool {
        name.range(of: "^[a-z][a-z0-9_.:-]{0,63}$", options: .regularExpression) != nil
    }

    static func isBlocked(_ key: String) -> Bool {
        key.split(separator: "_").contains { blockedWords.contains(String($0)) } || blockedInside.contains { key.contains($0) }
    }

    /// The collector's `clean`: keys sorted so the 8-prop cap is deterministic in Swift.
    static func clean(_ props: [String: Value]?) -> [String: Value]? {
        guard let props else { return nil }
        var out: [String: Value] = [:]
        for key in props.keys.sorted() {
            if out.count >= 8 { break }
            guard key.range(of: "^[a-z][a-z0-9_]{0,31}$", options: .regularExpression) != nil, !isBlocked(key), let value = props[key] else { continue }
            switch value {
            case .bool: out[key] = value
            case .number(let n) where n.isFinite: out[key] = value
            case .text(let s) where s.count <= 80: out[key] = value
            default: continue
            }
        }
        return out.isEmpty ? nil : out
    }

    private static let idAlphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")

    /// 20 random URL-safe characters, inside the HRVST server's event id rule (`^[A-Za-z0-9_-]{8,40}$`).
    static func eventID() -> String {
        String((0..<20).map { _ in idAlphabet[Int.random(in: 0..<idAlphabet.count)] })
    }

    static func stamp(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    /// Record one action. Queues until a Cumulus ID token is present.
    public func track(_ name: String, _ props: [String: Value]? = nil) async {
        guard Self.isEventName(name) else { return }
        queue.append(Event(name: name, at: Self.stamp(now()), props: Self.clean(props), eid: Self.eventID()))
        if queue.count > Self.maxQueue { queue.removeFirst(queue.count - Self.maxQueue) }
        guard token() != nil else { return }
        _ = await enable()
        let failing = sendFailedAt.map { now().timeIntervalSince($0) < Self.retryAfter } ?? false
        if queue.count >= Self.flushAt && !failing { await flush() } else { schedule(Self.flushAfter) }
    }

    /// Create the collection record (no UI). Called on launch and after sign-in.
    @discardableResult
    public func enable() async -> Bool {
        guard token() != nil else { return false }
        if recorded { return true }
        if let at = recordFailedAt, now().timeIntervalSince(at) < Self.retryAfter { return false }
        do {
            _ = try await post("/consents", ["app": app])
            recorded = true
            recordFailedAt = nil
            await flush()
            return true
        } catch {
            recordFailedAt = now()
            return false
        }
    }

    /// Send what is waiting (also called when the app goes to the background).
    public func flush() async {
        scheduled?.cancel()
        scheduled = nil
        guard token() != nil, !queue.isEmpty else { return }
        let batch = Array(queue.prefix(Self.maxQueue))
        queue.removeFirst(batch.count)
        let events: [[String: Any]] = batch.map { e in
            var o: [String: Any] = ["name": e.name, "at": e.at]
            if !e.eid.isEmpty { o["eid"] = e.eid }
            if let p = e.props { o["props"] = p.mapValues(\.json) }
            return o
        }
        do {
            _ = try await post("/events", ["app": app, "events": events])
            sendFailedAt = nil
        } catch let error as VeilAPIError where error.code == "400" || error.code == "413" {
            return
        } catch {
            sendFailedAt = now()
            queue.insert(contentsOf: batch, at: 0)
            if queue.count > Self.maxQueue { queue.removeLast(queue.count - Self.maxQueue) }
            schedule(Self.retryAfter)
        }
    }

    /// Drop waiting events (after the person erased their user file, or signed out).
    public func clear() {
        queue = []
        scheduled?.cancel()
        scheduled = nil
        recorded = false
    }

    public var waiting: Int { queue.count }

    private func schedule(_ seconds: TimeInterval) {
        guard scheduled == nil else { return }
        scheduled = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await self?.timerFired()
        }
    }

    private func timerFired() async {
        scheduled = nil
        await flush()
    }

    private func post(_ path: String, _ body: [String: Any]) async throws -> HTTPResponse {
        guard let t = token() else { throw VeilAPIError("not_signed_in") }
        let url = URL(string: endpoint.absoluteString + path)!
        let data = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        let response = try await transport.send(HTTPRequest(
            method: "POST", url: url,
            headers: ["authorization": "Bearer \(t)", "content-type": "application/json"],
            body: data
        ))
        guard (200..<300).contains(response.status) else { throw VeilAPIError(String(response.status)) }
        return response
    }
}
