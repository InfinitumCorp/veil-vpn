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
/// Like the collector (HRVST `bc29d4e`), events not sent before the app closes wait on the device
/// (`hrvst-usage:q:<app>`, at most 100, none older than 7 days) and go out on the next launch with their
/// original event ids; `clear()` (sign-out, erase) empties that store.
public actor HRVSTUsage {
    public static let flushAfter: TimeInterval = 15
    public static let retryAfter: TimeInterval = 30
    public static let flushAt = 20
    public static let maxQueue = 100
    public static let keepFor: TimeInterval = 7 * 24 * 60 * 60

    static let blockedWords: [String] = [
        "email", "mail", "phone", "tel", "name", "address", "addr", "ip", "lat", "lng", "lon", "latitude", "longitude",
        "geo", "location", "loc", "gps", "device", "ua", "useragent", "agent", "token", "password", "pass", "card",
        "cid", "user", "userid", "uid", "id", "account", "session", "cookie", "fingerprint", "imei", "mac", "serial",
    ]
    static let blockedInside = blockedWords.filter { $0.count >= 4 }

    public enum Value: Equatable, Sendable, Codable {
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

        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let b = try? c.decode(Bool.self) { self = .bool(b) }
            else if let n = try? c.decode(Double.self) { self = .number(n) }
            else { self = .text(try c.decode(String.self)) }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .bool(let b): try c.encode(b)
            case .number(let n): try c.encode(n)
            case .text(let s): try c.encode(s)
            }
        }
    }

    public struct Event: Equatable, Sendable, Codable {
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
    private let store: HRVSTQueueStore?
    private let owner: (@Sendable () -> String?)?
    /// What an earlier launch left: merged into the queue once that same owner is signed in, else dropped.
    private var restored: Saved?

    struct Saved: Codable, Equatable {
        var owner: String
        var events: [Event]
    }

    /// `store`: where unsent events wait between launches. `nil` keeps them in memory only.
    /// `owner`: a SHA-256 (hex) of the Cumulus ID username, never the username. Like the collector, nothing is
    /// kept on the device without one, and what is kept goes out only when that same person is signed in.
    public init(app: String, endpoint: URL, transport: HTTPTransport, token: @escaping @Sendable () -> String?,
                now: @escaping @Sendable () -> Date = { Date() }, store: HRVSTQueueStore? = nil,
                owner: (@Sendable () -> String?)? = nil) {
        self.app = app
        var raw = endpoint.absoluteString
        while raw.hasSuffix("/") { raw.removeLast() }
        self.endpoint = URL(string: raw) ?? endpoint
        self.transport = transport
        self.token = token
        self.now = now
        self.store = store
        self.owner = owner
        self.restored = Self.restore(store, now: now())
        if restored == nil { store?.save(nil) }   // nothing valid was left: drop a stale or damaged entry
    }

    /// The store key the collector uses in `localStorage`.
    public static func storeKey(_ app: String) -> String { "hrvst-usage:q:\(app)" }

    /// Saved events that are still valid: a known name shape, not older than 7 days, the newest 100.
    static func restore(_ store: HRVSTQueueStore?, now: Date) -> Saved? {
        guard let data = store?.load(), let saved = try? JSONDecoder().decode(Saved.self, from: data), !saved.owner.isEmpty else { return nil }
        let oldest = now.addingTimeInterval(-keepFor)
        let kept = saved.events.filter { e in
            guard isEventName(e.name), let at = parseStamp(e.at) else { return false }
            return at >= oldest
        }
        return kept.isEmpty ? nil : Saved(owner: saved.owner, events: Array(kept.suffix(maxQueue)))
    }

    private func currentOwner() -> String? {
        guard let o = owner?(), !o.isEmpty else { return nil }
        return o
    }

    /// Writes what waits (the earlier launch's events first). Without an owner nothing is kept on the device.
    private func persist() {
        guard let store else { return }
        let who = currentOwner() ?? restored?.owner
        var events = queue
        if let r = restored, r.owner == who { events = r.events + events }
        guard let who, !events.isEmpty, let data = try? JSONEncoder().encode(Saved(owner: who, events: Array(events.suffix(Self.maxQueue)))) else {
            store.save(nil)
            return
        }
        store.save(data)
    }

    /// Once someone is signed in: the earlier launch's events join the queue if they are that person's, else go.
    private func adoptRestored() {
        guard let r = restored, let who = currentOwner() else { return }
        if who == r.owner {
            queue = r.events + queue
            if queue.count > Self.maxQueue { queue.removeFirst(queue.count - Self.maxQueue) }
        }
        restored = nil
        persist()
    }

    /// The collector's `isEnabled()`: a Cumulus ID token is present.
    public var isEnabled: Bool { token() != nil }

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

    static func parseStamp(_ text: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: text) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)
    }

    /// Record one action. Queues until a Cumulus ID token is present.
    public func track(_ name: String, _ props: [String: Value]? = nil) async {
        guard Self.isEventName(name) else { return }
        queue.append(Event(name: name, at: Self.stamp(now()), props: Self.clean(props), eid: Self.eventID()))
        if queue.count > Self.maxQueue { queue.removeFirst(queue.count - Self.maxQueue) }
        persist()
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
        guard token() != nil else { return }
        adoptRestored()
        guard !queue.isEmpty else { return }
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
            persist()
        } catch let error as VeilAPIError where error.code == "400" || error.code == "413" {
            persist()
            return
        } catch {
            sendFailedAt = now()
            queue.insert(contentsOf: batch, at: 0)
            if queue.count > Self.maxQueue { queue.removeLast(queue.count - Self.maxQueue) }
            persist()
            schedule(Self.retryAfter)
        }
    }

    /// Drop waiting events (after the person erased their user file, or signed out).
    public func clear() {
        queue = []
        restored = nil
        persist()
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

/// Where unsent HRVST events wait between launches (the collector uses `localStorage`).
public protocol HRVSTQueueStore: Sendable {
    func load() -> Data?
    /// `nil` removes the saved queue.
    func save(_ data: Data?)
}

/// `UserDefaults` under the collector's key. Holds event names, times, ids and allowlisted props only;
/// the Cumulus ID token stays in the Keychain.
public final class UserDefaultsQueueStore: HRVSTQueueStore, @unchecked Sendable {
    private let defaults: UserDefaults
    private let key: String

    public init(app: String, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.key = HRVSTUsage.storeKey(app)
    }

    public func load() -> Data? { defaults.data(forKey: key) }

    public func save(_ data: Data?) {
        if let data { defaults.set(data, forKey: key) } else { defaults.removeObject(forKey: key) }
    }
}
