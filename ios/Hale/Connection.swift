import Foundation
import Security
#if canImport(zlib)
import zlib
#endif

/// The server this phone sends to, and the write-only token it received when pairing.
struct Connection: Codable, Equatable {
    let server: URL
    let token: String
}

enum HaleError: LocalizedError, Equatable {
    case message(String)
    /// The server no longer accepts this phone's token.
    case revoked
    /// No answer, or the answer of a proxy that could not reach the server (502, 503, 504):
    /// the server is restarting, or the network is away. Nothing was stored, and nothing is
    /// wrong with what was sent, so it is sent again later. retryAfter is what the server
    /// asked for, in seconds, when it said.
    case unreachable(String, retryAfter: TimeInterval?)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .revoked: return "This iPhone was disconnected on the server. Pair it again."
        case .unreachable(let text, _): return text
        }
    }
}

/// Keeps the connection in the Keychain: encrypted at rest, never in backups of other devices,
/// and readable in the background once the phone has been unlocked after a restart.
enum ConnectionStore {
    private static var base: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.hale.connection",
            kSecAttrAccount as String: "server",
        ]
    }

    static func load() -> Connection? {
        var query = base
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Connection.self, from: data)
    }

    static func save(_ connection: Connection) throws {
        let data = try JSONEncoder().encode(connection)
        delete()
        var attributes = base
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw HaleError.message("The connection could not be saved in the Keychain (error \(status)). Restart your iPhone and pair again.")
        }
    }

    static func delete() {
        SecItemDelete(base as CFDictionary)
    }
}

/// What the QR code on the server's pairing screen contains: hale://pair?s=<server>&c=<code>
struct PairingLink: Equatable {
    let server: URL
    let code: String

    init?(url: URL) {
        guard url.scheme?.lowercased() == "hale",
              url.host?.lowercased() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let address = items.first(where: { $0.name == "s" })?.value,
              let code = items.first(where: { $0.name == "c" })?.value
        else { return nil }
        self.init(server: address, code: code)
    }

    init?(text: String) {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url: url)
    }

    /// Accepts what a person types: "hale.example.com", "192.168.1.20:4319", "abcd-2345".
    init?(server address: String, code: String) {
        var text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        let cleanCode = code.uppercased().filter { $0.isLetter || $0.isNumber }
        guard !text.isEmpty, !cleanCode.isEmpty else { return nil }
        if !text.contains("://") {
            text = (PairingLink.isLocal(text) ? "http://" : "https://") + text
        }
        guard let url = URL(string: text),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty
        else { return nil }
        self.server = url
        self.code = cleanCode
    }

    /// Addresses on a home network are served over plain HTTP; everything else gets HTTPS.
    private static func isLocal(_ address: String) -> Bool {
        let host = address.split(separator: "/").first.map(String.init) ?? address
        let name = host.split(separator: ":").first.map(String.init) ?? host
        let isIPv4 = !name.isEmpty && name.allSatisfy { $0.isNumber || $0 == "." }
        return isIPv4 || !name.contains(".") || name.hasSuffix(".local")
    }
}

/// What made the app sync. The server keeps it with every delivery, so that a gap in the
/// data can be traced to the wake-up that did not happen.
enum SyncCause: String, Sendable {
    case observer
    case appOpen = "app_open"
    case backgroundRefresh = "bg_refresh"
    case backgroundProcessing = "bg_processing"
    case unlock
    case network
    /// Another try after the server could not be reached.
    case retry
}

/// How one upload is described to the server, in the X-Hale-Sync headers.
struct Delivery: Sendable {
    /// True while the history from before pairing is being sent, false for new data.
    let historical: Bool
    let cause: SyncCause
    /// One id for all requests of one sync.
    let session: String
}

/// Makes a request body smaller. Health data as JSON shrinks to about a ninth, and on a phone the
/// upload is what takes the time.
enum Gzip {
    /// Nil when it cannot be done here; the body then goes out as it is.
    static func pack(_ data: Data) -> Data? {
        #if canImport(zlib)
        guard !data.isEmpty else { return nil }
        var stream = z_stream()
        // Level 1: the higher ones take up to six times as long and save another tenth.
        // 16 on top of the window size asks for gzip instead of zlib's own wrapper.
        guard deflateInit2_(&stream, 1, Z_DEFLATED, MAX_WBITS + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { return nil }
        defer { deflateEnd(&stream) }
        var packed = Data(count: Int(deflateBound(&stream, uLong(data.count))))
        let room = packed.count
        let result = data.withUnsafeBytes { (input: UnsafeRawBufferPointer) in
            packed.withUnsafeMutableBytes { (output: UnsafeMutableRawBufferPointer) in
                stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
                stream.avail_in = uInt(data.count)
                stream.next_out = output.bindMemory(to: Bytef.self).baseAddress
                stream.avail_out = uInt(room)
                return deflate(&stream, Z_FINISH)
            }
        }
        guard result == Z_STREAM_END else { return nil }
        packed.removeSubrange(Int(stream.total_out)...)
        return packed
        #else
        return nil
        #endif
    }
}

/// The servers that said they take a gzipped send, in their answer to pairing or to a send. An
/// older server does not say so and would refuse one. Not kept between starts of the app: the
/// first send then goes out plain, and its answer settles it.
private final class GzipServers: @unchecked Sendable {
    static let shared = GzipServers()
    private let lock = NSLock()
    private var known = Set<URL>()

    func contains(_ server: URL) -> Bool { lock.withLock { known.contains(server) } }
    /// What a server's answer said it takes: its Accept-Encoding header, nil when it had none.
    func note(_ server: URL, _ encodings: String?) {
        let takesGzip = encodings?.lowercased().contains("gzip") ?? false
        lock.withLock {
            if takesGzip { known.insert(server) } else { known.remove(server) }
        }
    }
}

/// The requests this app makes: pairing, sending measurements, and saying goodbye.
enum Server {
    private struct PairReply: Decodable {
        let token: String
    }

    private struct Failure: Decodable {
        let error: String
    }

    /// Pairing is usually the first time the app reaches a server on the home network, and that
    /// makes iOS ask for permission. A request that waits for connectivity goes through once the
    /// question is answered; one that does not wait fails while the question is still on screen.
    private static let patient: URLSession = {
        let configuration = URLSessionConfiguration.default
        #if canImport(Darwin)
        configuration.waitsForConnectivity = true
        #endif
        configuration.timeoutIntervalForResource = 45
        return URLSession(configuration: configuration)
    }()

    static func pair(_ link: PairingLink, deviceName: String) async throws -> Connection {
        let body = try JSONSerialization.data(withJSONObject: ["code": link.code, "name": deviceName])
        let (data, status, takes, _) = try await post(link.server.appendingPathComponent("api/pair"), body: body, token: nil, session: patient)
        guard status == 200, let reply = try? JSONDecoder().decode(PairReply.self, from: data) else {
            throw HaleError.message(message(from: data) ?? "The server did not accept this code (status \(status)). Choose Pair iPhone on your Olna server for a new one.")
        }
        GzipServers.shared.note(link.server, takes)
        return Connection(server: link.server, token: reply.token)
    }

    /// How long to wait before each new try of a request that carries history. Years of it take
    /// hundreds of requests, and one that is lost on the way must not end the whole sync.
    private static let pauses: [Double] = [1, 2, 4, 8]

    /// A busy server says when to come back (Retry-After). That is not a failure, so it takes
    /// none of the tries above. This is how many seconds one request goes along with it: new
    /// data has another chance at the next sync, history is what the sync is for.
    private static func patience(_ delivery: Delivery) -> Double { delivery.historical ? 900 : 30 }

    /// Returns only when the server has stored the batch. The caller remembers its progress
    /// after that and not before, so nothing is lost when a request fails halfway.
    static func send(_ batch: Batch, over connection: Connection, as delivery: Delivery) async throws {
        let body = try JSONEncoder().encode(batch)
        let headers = [
            "X-Hale-Sync-Type": delivery.historical ? "historical" : "live",
            "X-Hale-Sync-Cause": delivery.cause.rawValue,
            "X-Hale-Sync-Session": delivery.session,
        ]
        var pauses = (delivery.historical ? Server.pauses : [])[...]
        var patience = Server.patience(delivery)
        while true {
            let status: Int
            let problem: HaleError
            var comeBackAfter: Double?
            do {
                let (data, answer, seconds) = try await deliver(body, headers: headers, over: connection)
                if (200..<300).contains(answer) { return }
                // Only the server's own "I do not know this token". A 403 can come from anything in
                // between, such as the sign-in page of a hotel network, and is an ordinary failure.
                if answer == 401 { throw HaleError.revoked }
                status = answer
                comeBackAfter = seconds
                problem = Server.restarting(answer, retryAfter: seconds, from: connection.server)
                    ?? HaleError.message(message(from: data) ?? "The server refused the data (status \(answer)). Olna keeps what it has not sent yet and tries again at the next sync.")
            } catch let error as HaleError where error != .revoked {
                status = 0
                problem = error
            }
            if status == 429 || status == 503, let seconds = comeBackAfter, seconds <= patience {
                patience -= seconds
                // Not to the second: a thousand phones that heard the same number spread out.
                try await Task.sleep(nanoseconds: UInt64(seconds * Double.random(in: 1...1.25) * 1_000_000_000))
                continue
            }
            // No answer, too busy, or restarting. Any other answer would be the same next time.
            guard [0, 429, 502, 503, 504].contains(status), let pause = pauses.popFirst() else { throw problem }
            try await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
        }
    }

    /// One request with a batch, gzipped when the server takes that.
    private static func deliver(_ body: Data, headers: [String: String], over connection: Connection) async throws -> (Data, Int, Double?) {
        let url = connection.server.appendingPathComponent("ingest")
        if GzipServers.shared.contains(connection.server), let packed = Gzip.pack(body) {
            let (data, status, _, seconds) = try await post(url, body: packed, token: connection.token, headers: headers.merging(["Content-Encoding": "gzip"]) { $1 })
            // The server was replaced by an older one since it said so: send it plain after all.
            guard status == 400 || status == 415 else { return (data, status, seconds) }
            GzipServers.shared.note(connection.server, nil)
        }
        let (data, status, takes, seconds) = try await post(url, body: body, token: connection.token, headers: headers)
        if (200..<300).contains(status) {
            GzipServers.shared.note(connection.server, takes)
        }
        return (data, status, seconds)
    }

    /// Tells the server that this phone is leaving, so it stops listing a phone that will never
    /// send again. Nobody waits for the answer: disconnecting also has to work without a network.
    static func forget(_ connection: Connection) {
        var request = URLRequest(url: connection.server.appendingPathComponent("api/token"))
        request.httpMethod = "DELETE"
        request.timeoutInterval = 10
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        let goodbye = request
        Task.detached {
            _ = try? await URLSession.shared.data(for: goodbye)
        }
    }

    /// The answer: its body, its status, the encodings the server takes in a request, and after
    /// how many seconds it wants to be asked again, when it said so.
    private static func post(_ url: URL, body: Data, token: String?, headers: [String: String] = [:], session: URLSession = .shared) async throws -> (Data, Int, String?, Double?) {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 60
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        for (name, value) in headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        request.httpBody = body
        do {
            let (data, response) = try await session.data(for: request)
            let http = response as? HTTPURLResponse
            let seconds = http?.value(forHTTPHeaderField: "Retry-After").flatMap { UInt($0) }.map { Double(max(1, $0)) }
            return (data, http?.statusCode ?? 0, http?.value(forHTTPHeaderField: "Accept-Encoding"), seconds)
        } catch {
            // iOS took back the background time this sync was running on. That is not a
            // problem with the server, and the next sync carries on from the same place.
            if Task.isCancelled { throw CancellationError() }
            // Plain HTTP is only used for a server on the home network.
            let atHome = url.scheme == "http"
                ? " It is on your home network: use the same Wi-Fi, and allow Olna under Settings › Privacy & Security › Local Network."
                : ""
            throw HaleError.unreachable("The server at \(url.host ?? "that address") cannot be reached. \(error.localizedDescription)\(atHome)", retryAfter: nil)
        }
    }

    /// 502 and 504 come from a proxy in front of the server that got no answer from it, 503 from
    /// a server that is starting, stopping or too busy. During a deploy that lasts a minute or so.
    /// The send loop first waits as the server asks; this is what it reports once it gives up,
    /// so the app tries again later instead of showing an error. Nil for any other status.
    static func restarting(_ status: Int, retryAfter: Double?, from server: URL) -> HaleError? {
        guard [502, 503, 504].contains(status) else { return nil }
        return HaleError.unreachable("The server at \(server.host ?? "that address") is not answering right now (status \(status)).", retryAfter: retryAfter)
    }

    private static func message(from data: Data) -> String? {
        (try? JSONDecoder().decode(Failure.self, from: data))?.error
    }
}
