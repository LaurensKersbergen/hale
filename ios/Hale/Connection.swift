import Foundation
import Security

/// The server this phone sends to, and the write-only token it received when pairing.
struct Connection: Codable, Equatable {
    let server: URL
    let token: String
}

enum HaleError: LocalizedError, Equatable {
    case message(String)
    /// The server no longer accepts this phone's token.
    case revoked

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .revoked: return "This iPhone was disconnected on the server. Pair it again."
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
            throw HaleError.message("The connection could not be saved in the Keychain (error \(status)).")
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
}

/// How one upload is described to the server, in the X-Hale-Sync headers.
struct Delivery: Sendable {
    /// True while the history from before pairing is being sent, false for new data.
    let historical: Bool
    let cause: SyncCause
    /// One id for all requests of one sync.
    let session: String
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
        let (data, status) = try await post(link.server.appendingPathComponent("api/pair"), body: body, token: nil, session: patient)
        guard status == 200, let reply = try? JSONDecoder().decode(PairReply.self, from: data) else {
            throw HaleError.message(message(from: data) ?? "The server did not accept this code (status \(status)).")
        }
        return Connection(server: link.server, token: reply.token)
    }

    /// Returns only when the server has stored the batch. The caller remembers its progress
    /// after that and not before, so nothing is lost when a request fails halfway.
    static func send(_ batch: Batch, over connection: Connection, as delivery: Delivery) async throws {
        let body = try JSONEncoder().encode(batch)
        let headers = [
            "X-Hale-Sync-Type": delivery.historical ? "historical" : "live",
            "X-Hale-Sync-Cause": delivery.cause.rawValue,
            "X-Hale-Sync-Session": delivery.session,
        ]
        let (data, status) = try await post(connection.server.appendingPathComponent("ingest"), body: body, token: connection.token, headers: headers)
        // Only the server's own "I do not know this token". A 403 can come from anything in
        // between, such as the sign-in page of a hotel network, and is an ordinary failure.
        if status == 401 { throw HaleError.revoked }
        guard (200..<300).contains(status) else {
            throw HaleError.message(message(from: data) ?? "The server refused the data (status \(status)).")
        }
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

    private static func post(_ url: URL, body: Data, token: String?, headers: [String: String] = [:], session: URLSession = .shared) async throws -> (Data, Int) {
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
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            // iOS took back the background time this sync was running on. That is not a
            // problem with the server, and the next sync carries on from the same place.
            if Task.isCancelled { throw CancellationError() }
            // Plain HTTP is only used for a server on the home network.
            let atHome = url.scheme == "http"
                ? " It is on your home network: use the same Wi-Fi, and allow Hale under Settings › Privacy & Security › Local Network."
                : ""
            throw HaleError.message("The server at \(url.host ?? "that address") cannot be reached. \(error.localizedDescription)\(atHome)")
        }
    }

    private static func message(from data: Data) -> String? {
        (try? JSONDecoder().decode(Failure.self, from: data))?.error
    }
}
