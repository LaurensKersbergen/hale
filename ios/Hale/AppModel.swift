import Combine
import Foundation
import HealthKit
import UIKit

/// Pairing state and the sync loop. Everything the screens show comes from here.
@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()

    @Published private(set) var connection: Connection?
    @Published private(set) var isPairing = false
    @Published private(set) var isSyncing = false
    /// The share of all kinds of data whose history is on the server to its beginning, 0 to 1.
    @Published private(set) var history = 0.0
    /// Records the server has stored since the app started, or since it was paired.
    @Published private(set) var sent = 0
    @Published private(set) var lastSync: Date?
    @Published private(set) var hasSentData = false
    @Published var problem: String?
    /// Since when the server has not been reachable, while it is not. Kept across launches, so
    /// that a wake-up hours later still knows how long it has been.
    @Published private(set) var unreachableSince: Date?

    /// The pauses before each new try while the server cannot be reached. A deploy takes a minute
    /// or so; whatever lasts longer is left to the usual wake-ups, so a server that is down for
    /// a day is not asked every few seconds by every phone. The checks make these short.
    var retryPauses: [TimeInterval] = [30, 120, 600]
    /// How long the server may be away before the app says so. Until then nothing is shown:
    /// a deploy is not something to worry about.
    var patience: TimeInterval = 15 * 60
    private var retry: Task<Void, Never>?
    private var retriesUsed = 0

    private let health = HealthReader()
    private let defaults = UserDefaults.standard
    /// Set when something asks for a sync while one runs: one more pass follows.
    private var requestedWhileBusy = false
    private var backgroundTime = UIBackgroundTaskIdentifier.invalid

    private enum Key {
        static let lastSync = "lastSync"
        static let hasSentData = "hasSentData"
        static let totalsThrough = "totalsThrough"
        static let unreachableSince = "unreachableSince"
        /// Progress per feed, each followed by the feed's name.
        static let progress = "sync."
        /// Where the next request for changes starts.
        static let anchor = "sync.anchor."
        /// Set once the anchor points at the moment the history was started from.
        static let caughtUp = "sync.caughtUp."
        /// How far back the history has been sent.
        static let cursor = "sync.cursor."
        /// Set once the history has been sent to its beginning.
        static let done = "sync.done."
        /// Anchors of the version that sent nine kinds of data.
        static let oldAnchors = "anchor."
    }

    /// Records per request. A large request is quicker while the app is open; in the background
    /// iOS allows little time and memory, and a small one is more likely to arrive whole.
    private var chunkSize: Int {
        UIApplication.shared.applicationState == .active ? 5000 : 500
    }

    /// Requests under way at the same time while history is sent, so that reading the next part
    /// from Health does not wait for the network, nor one request for the answer to another.
    private static let uploads = 3
    /// Kinds of data that are asked for at the same time when looking for what is new.
    private static let readers = 4

    private init() {
        connection = ConnectionStore.load()
        lastSync = defaults.object(forKey: Key.lastSync) as? Date
        hasSentData = defaults.bool(forKey: Key.hasSentData)
        unreachableSince = defaults.object(forKey: Key.unreachableSince) as? Date
        measureHistory()
    }

    func launch() {
        guard connection != nil else { return }
        Task { await sync(.appOpen) }
    }

    // MARK: Pairing

    func pair(_ link: PairingLink) async {
        guard !isPairing else { return }
        isPairing = true
        problem = nil
        defer { isPairing = false }
        do {
            let paired = try await Server.pair(link, deviceName: UIDevice.current.name)
            try ConnectionStore.save(paired)
            forgetProgress()
            connection = paired
        } catch {
            problem = error.localizedDescription
            return
        }
        await sync()
    }

    /// - Parameter tellServer: off when the server is the one that ended it.
    func disconnect(tellServer: Bool = true) {
        // Before the token is forgotten, and without waiting for the answer.
        if tellServer, let connection { Server.forget(connection) }
        ConnectionStore.delete()
        forgetProgress()
        connection = nil
        problem = nil
    }

    /// A new server starts from nothing, so everything is sent again.
    private func forgetProgress() {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(Key.progress) || key.hasPrefix(Key.oldAnchors) {
            defaults.removeObject(forKey: key)
        }
        defaults.removeObject(forKey: Key.totalsThrough)
        defaults.removeObject(forKey: Key.lastSync)
        defaults.removeObject(forKey: Key.hasSentData)
        lastSync = nil
        hasSentData = false
        sent = 0
        measureHistory()
        serverBack()
    }

    // MARK: Sync

    /// The connection changed under a running sync: the person disconnected, or paired again.
    private struct Superseded: Error {}

    /// Whether the history may be sent now. It takes long, and in the background iOS suspends
    /// the app long before it is done. A sync that Apple Health started must then be over
    /// quickly: Health waits for the app to say it is finished, and wakes an app that does not
    /// say so less and less often. The one place for long work in the background is a
    /// processing task, which iOS runs when the phone is idle.
    private func mayContinueHistory(_ cause: SyncCause) -> Bool {
        if cause == .backgroundProcessing { return true }
        return cause != .observer && UIApplication.shared.applicationState == .active
    }

    private var historyRemains: Bool { history < 1 }

    private func measureHistory() {
        history = Double(Feed.all.filter { defaults.bool(forKey: Key.done + $0.name) }.count) / Double(Feed.all.count)
    }

    /// Sends everything that is new since the last sync, then carries on with the history when
    /// that is allowed (see above). Safe to call as often as you like: there is one sync at a
    /// time, and calls that arrive while it runs are folded into one extra pass.
    func sync(_ cause: SyncCause = .appOpen) async {
        guard connection != nil else { return }
        if isSyncing {
            requestedWhileBusy = true
            return
        }

        isSyncing = true
        beginBackgroundTime()
        defer {
            isSyncing = false
            endBackgroundTime()
        }

        do {
            try await health.authorize()
        } catch {
            problem = error.localizedDescription
            return
        }
        // From here on iOS wakes the app when Health receives new data.
        await health.observe { [weak self] in
            await self?.sync(.observer)
        }

        repeat {
            // Read again for every pass: the person may have paired with another server since.
            guard let connection else { return }
            requestedWhileBusy = false
            do {
                try await sendEverythingNew(over: connection, cause: cause)
                problem = nil
                serverBack()
                lastSync = Date()
                defaults.set(lastSync, forKey: Key.lastSync)
            } catch HaleError.revoked {
                // Only the token that was refused is given up. A sync that was still running
                // with the token of an earlier pairing must not undo the new one.
                guard self.connection == connection else {
                    requestedWhileBusy = true
                    continue
                }
                disconnect(tellServer: false)
                problem = HaleError.revoked.localizedDescription
                return
            } catch HaleError.unreachable(_, let retryAfter) {
                // Progress is remembered only for what the server stored, so what was not sent
                // stays where it is and goes with the next try.
                guard self.connection == connection else {
                    requestedWhileBusy = true
                    continue
                }
                serverAway(retryAfter: retryAfter)
                return
            } catch is Superseded {
                requestedWhileBusy = true
            } catch is CancellationError {
                // iOS ended the background task this sync ran in. Progress is saved per request.
                return
            } catch let error as HKError where error.code == .errorDatabaseInaccessible {
                // The phone is locked: Health is encrypted until it is unlocked again.
                return
            } catch {
                problem = error.localizedDescription
                // The server answered, with a refusal: it is reachable.
                if error is HaleError { serverBack() }
                return
            }
        } while requestedWhileBusy

        // Health has its answer by the time this runs. With the app open there is no reason
        // to leave the history for later.
        if cause == .observer, historyRemains, mayContinueHistory(.appOpen) {
            Task { await self.sync(.appOpen) }
        }
    }

    /// The server could not be reached. Tries again after a pause, at most retryPauses.count
    /// times in a row; says so only once it has been away for longer than patience.
    private func serverAway(retryAfter: TimeInterval?) {
        let since = unreachableSince ?? Date()
        if unreachableSince == nil {
            unreachableSince = since
            defaults.set(since, forKey: Key.unreachableSince)
        }
        if Date().timeIntervalSince(since) >= patience, let server = connection?.server {
            let format = DateFormatter()
            format.dateStyle = Calendar.current.isDateInToday(since) ? .none : .medium
            format.timeStyle = .short
            let time = format.string(from: since)
            problem = Server.isAtHome(server)
                ? "No answer since \(time). Nothing is lost: Olna syncs once you are on the same Wi\u{2011}Fi as your server.\n\(Server.localNetworkHelp)"
                : "No answer since \(time). Nothing is lost: Olna syncs as soon as it can connect again."
        } else {
            problem = nil
        }
        guard retry == nil, retriesUsed < retryPauses.count else { return }
        // The server may ask for a longer pause; it does not get a shorter one, nor one over an hour.
        let pause = max(retryPauses[retriesUsed], min(retryAfter ?? 0, 3600))
        retriesUsed += 1
        retry = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
            guard let self, !Task.isCancelled else { return }
            self.retry = nil
            await self.sync(.retry)
        }
    }

    /// The server answered, or this phone is no longer paired with it.
    private func serverBack() {
        retry?.cancel()
        retry = nil
        retriesUsed = 0
        guard unreachableSince != nil else { return }
        unreachableSince = nil
        defaults.removeObject(forKey: Key.unreachableSince)
    }

    /// Gives a sync that is under way a little time to finish when the app goes to the background.
    /// When iOS says the time is up it has to be given back: an app that holds on to it is
    /// terminated, while one that lets go is suspended and carries on the next time it runs.
    private func beginBackgroundTime() {
        backgroundTime = UIApplication.shared.beginBackgroundTask(withName: "Olna sync") { [weak self] in
            // iOS calls this on the main thread.
            MainActor.assumeIsolated {
                guard let self else { return }
                self.endBackgroundTime()
            }
        }
    }

    private func endBackgroundTime() {
        guard backgroundTime != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTime)
        backgroundTime = .invalid
    }

    private func sendEverythingNew(over connection: Connection, cause: SyncCause) async throws {
        let session = UUID().uuidString
        let live = Delivery(historical: false, cause: cause, session: session)
        let historical = Delivery(historical: true, cause: cause, session: session)

        // Additive kinds (steps, energy, distance): hourly totals, re-sent for the last few days
        // because an Apple Watch can deliver its data to the phone hours after the fact.
        let now = Date()
        let through = defaults.object(forKey: Key.totalsThrough) as? Date
        let from = HealthReader.utcDay((through ?? now).addingTimeInterval(-3 * 86400))
        let totals: [Metric] = Feed.all.compactMap { if case .totals(let metric) = $0 { return metric } else { return nil } }
        let recent = try await each(totals) { metric in
            try await self.health.hourlyTotals(metric, from: from, to: now)
        }
        try await send(Batch(samples: recent.flatMap { $0 }), over: connection, as: live)
        defaults.set(now, forKey: Key.totalsThrough)
        // The history of these kinds is everything before the first of those days.
        for metric in totals where defaults.object(forKey: Key.cursor + metric.identifier.rawValue) == nil {
            defaults.set(from, forKey: Key.cursor + metric.identifier.rawValue)
        }

        // Every other kind: what was added to or removed from Health since the previous sync.
        // A feed that has not started yet is left to the history below.
        try await each(Feed.all.filter { defaults.bool(forKey: Key.caughtUp + $0.name) }) { feed in
            var anchor = self.loadAnchor(feed.name)
            while true {
                try Task.checkCancellation()
                let page = try await self.health.changes(feed, after: anchor, limit: self.chunkSize)
                try await self.send(page.batch, over: connection, as: live)
                guard let next = page.anchor else { break }
                self.saveAnchor(next, feed.name)
                anchor = next
                if !page.hasMore { break }
            }
        }

        try await sendHistory(over: connection, as: historical, cause: cause)
    }

    /// Does something for every item, a few at a time, and returns what came out in the order in
    /// which it was done. The first error ends the rest.
    @discardableResult
    private func each<Item: Sendable, Output: Sendable>(_ items: [Item], _ work: @escaping @MainActor @Sendable (Item) async throws -> Output) async throws -> [Output] {
        try await withThrowingTaskGroup(of: Output.self) { group in
            var rest = items[...]
            for item in rest.prefix(AppModel.readers) { group.addTask { try await work(item) } }
            rest = rest.dropFirst(AppModel.readers)
            var done: [Output] = []
            while let output = try await group.next() {
                done.append(output)
                if let item = rest.popFirst() { group.addTask { try await work(item) } }
            }
            return done
        }
    }

    // MARK: History

    /// How far one feed's history has been read, which runs ahead of how far it has been stored.
    @MainActor
    private final class Place {
        /// Where the next part starts.
        var cursor: Date?
        private var parts: [(id: Int, cursor: Date?, isLast: Bool, isStored: Bool)] = []
        private var count = 0

        init(cursor: Date?) { self.cursor = cursor }

        /// Notes a part that was read and is about to be sent.
        func add(isLast: Bool) -> Int {
            count += 1
            parts.append((count, cursor, isLast, false))
            return count
        }

        /// The server has this part. Returns how far everything is stored without a gap: a part
        /// can arrive before the one that was read before it, and then does not count yet.
        func stored(_ id: Int) -> (cursor: Date?, isDone: Bool)? {
            guard let index = parts.firstIndex(where: { $0.id == id }) else { return nil }
            parts[index].isStored = true
            var reached: (cursor: Date?, isDone: Bool)?
            while let first = parts.first, first.isStored {
                reached = (first.cursor, first.isLast)
                parts.removeFirst()
            }
            return reached
        }
    }

    /// The newest part of every kind first, one part per kind in turn, so that the last weeks of
    /// everything are on the server long before the first year of anything. Parts are read one
    /// after the other and sent a few at a time. Progress is remembered once the server has a
    /// part and all newer ones of its kind, so a sync that is interrupted resumes where it
    /// stopped, and nothing is skipped.
    private func sendHistory(over connection: Connection, as delivery: Delivery, cause: SyncCause) async throws {
        var open = Feed.all.filter { !defaults.bool(forKey: Key.done + $0.name) }
        guard !open.isEmpty, mayContinueHistory(cause) else { return }

        // A phone that locks itself halfway stops the sync: iOS suspends the app, and Health
        // cannot be read. This only holds while the app is on the screen.
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }

        var places: [String: Place] = [:]
        try await withThrowingTaskGroup(of: Void.self) { group in
            var sending = 0
            // When something new came up the caller starts over, and new data goes before old.
            while !open.isEmpty, !requestedWhileBusy, mayContinueHistory(cause) {
                try Task.checkCancellation()
                let feed = open.removeFirst()
                let place = places[feed.name] ?? Place(cursor: defaults.object(forKey: Key.cursor + feed.name) as? Date)
                places[feed.name] = place

                let (batch, hasMore) = try await readOlder(feed, from: place, over: connection)
                if hasMore { open.append(feed) }
                let part = place.add(isLast: !hasMore)
                if batch.count == 0 {
                    try store(part, of: feed, at: place, over: connection)
                    continue
                }
                if sending >= AppModel.uploads {
                    try await group.next()
                    sending -= 1
                }
                sending += 1
                group.addTask {
                    try await self.send(batch, over: connection, as: delivery)
                    try await self.store(part, of: feed, at: place, over: connection)
                }
            }
            try await group.waitForAll()
        }
    }

    /// Remembers that the server has a part.
    private func store(_ part: Int, of feed: Feed, at place: Place, over connection: Connection) throws {
        guard self.connection == connection else { throw Superseded() }
        guard let reached = place.stored(part) else { return }
        if let cursor = reached.cursor { defaults.set(cursor, forKey: Key.cursor + feed.name) }
        if reached.isDone {
            defaults.set(true, forKey: Key.done + feed.name)
            measureHistory()
        }
    }

    /// Reads the next older part of one feed and moves its place. The second value is false once
    /// the feed has been read to its beginning.
    private func readOlder(_ feed: Feed, from place: Place, over connection: Connection) async throws -> (Batch, Bool) {
        let size = chunkSize

        if case .totals(let metric) = feed {
            // An hour is one record, so this many days fill one request.
            // The cursor is set with the first totals, above. Without one there is nothing to go on.
            guard let end = place.cursor else { return (Batch(), false) }
            let start = end.addingTimeInterval(-Double(size / 24) * 86400)
            let totals = try await health.hourlyTotals(metric, from: start, to: end)
            let hasMore = try await health.hasSamples(of: metric, before: start)
            place.cursor = start
            return (Batch(samples: totals), hasMore)
        }

        // First the anchor of this moment, so that whatever changes while the history is on its
        // way is picked up as new data. Health only gives it at the end of all there is.
        if !defaults.bool(forKey: Key.caughtUp + feed.name) {
            var anchor = loadAnchor(feed.name)
            if anchor == nil { anchor = try await health.recentAnchor(feed) }
            while true {
                try Task.checkCancellation()
                let page = try await health.changes(feed, after: anchor, limit: 10_000, keep: false)
                guard self.connection == connection else { throw Superseded() }
                if let next = page.anchor {
                    saveAnchor(next, feed.name)
                    anchor = next
                }
                if !page.hasMore { break }
            }
            defaults.set(true, forKey: Key.caughtUp + feed.name)
        }

        let page = try await health.history(feed, endingBy: place.cursor, limit: size)
        if let oldest = page.oldest { place.cursor = oldest }
        return (page.batch, page.hasMore)
    }

    /// Sends a batch in requests of at most one chunk. Returns once the server has stored it all.
    private func send(_ batch: Batch, over connection: Connection, as delivery: Delivery) async throws {
        var rest = batch
        while rest.count > 0 {
            let part = rest.take(chunkSize)
            try await Server.send(part, over: connection, as: delivery)
            // The caller is about to remember its progress. That progress belongs to the server
            // this went to, which is no longer the one the phone is paired with.
            guard self.connection == connection else { throw Superseded() }
            sent += part.count
            if !hasSentData {
                hasSentData = true
                defaults.set(true, forKey: Key.hasSentData)
            }
        }
    }

    private func loadAnchor(_ name: String) -> HKQueryAnchor? {
        guard let data = defaults.data(forKey: Key.anchor + name) else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }

    private func saveAnchor(_ anchor: HKQueryAnchor, _ name: String) {
        guard let data = try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true) else { return }
        defaults.set(data, forKey: Key.anchor + name)
    }
}
