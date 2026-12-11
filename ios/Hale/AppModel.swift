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
    /// What is being sent right now, for example "sleep".
    @Published private(set) var activity: String?
    @Published private(set) var lastSync: Date?
    @Published private(set) var hasSentData = false
    @Published var problem: String?

    private let health = HealthReader()
    private let defaults = UserDefaults.standard
    /// Set when something asks for a sync while one runs: one more pass follows.
    private var requestedWhileBusy = false
    private var backgroundTime = UIBackgroundTaskIdentifier.invalid

    private enum Key {
        static let lastSync = "lastSync"
        static let hasSentData = "hasSentData"
        static let totalsThrough = "totalsThrough"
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
        UIApplication.shared.applicationState == .active ? 2000 : 500
    }

    private init() {
        connection = ConnectionStore.load()
        lastSync = defaults.object(forKey: Key.lastSync) as? Date
        hasSentData = defaults.bool(forKey: Key.hasSentData)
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

    private var historyRemains: Bool {
        Feed.all.contains { !defaults.bool(forKey: Key.done + $0.name) }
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
            activity = nil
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
                return
            }
        } while requestedWhileBusy

        // Health has its answer by the time this runs. With the app open there is no reason
        // to leave the history for later.
        if cause == .observer, historyRemains, mayContinueHistory(.appOpen) {
            Task { await self.sync(.appOpen) }
        }
    }

    /// Gives a sync that is under way a little time to finish when the app goes to the background.
    /// When iOS says the time is up it has to be given back: an app that holds on to it is
    /// terminated, while one that lets go is suspended and carries on the next time it runs.
    private func beginBackgroundTime() {
        backgroundTime = UIApplication.shared.beginBackgroundTask(withName: "Hale sync") { [weak self] in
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
        var recent = Batch()
        for case .totals(let metric) in Feed.all {
            activity = metric.title
            recent.samples += try await health.hourlyTotals(metric, from: from, to: now)
        }
        try await send(recent, over: connection, as: live)
        defaults.set(now, forKey: Key.totalsThrough)
        // The history of these kinds is everything before the first of those days.
        for case .totals(let metric) in Feed.all where defaults.object(forKey: Key.cursor + metric.identifier.rawValue) == nil {
            defaults.set(from, forKey: Key.cursor + metric.identifier.rawValue)
        }

        // Every other kind: what was added to or removed from Health since the previous sync.
        // A feed that has not started yet is left to the history below.
        for feed in Feed.all where defaults.bool(forKey: Key.caughtUp + feed.name) {
            activity = feed.title
            var anchor = loadAnchor(feed.name)
            while true {
                try Task.checkCancellation()
                let page = try await health.changes(feed, after: anchor, limit: chunkSize)
                try await send(page.batch, over: connection, as: live)
                guard let next = page.anchor else { break }
                saveAnchor(next, feed.name)
                anchor = next
                if !page.hasMore { break }
            }
        }

        // History: the newest part of every kind first, one request per kind in turn, so that
        // the last weeks of everything are on the server long before the first year of anything.
        var open = Feed.all.filter { !defaults.bool(forKey: Key.done + $0.name) }
        while !open.isEmpty, mayContinueHistory(cause) {
            var unfinished: [Feed] = []
            for feed in open {
                try Task.checkCancellation()
                activity = feed.title
                if try await sendOlder(feed, over: connection, as: historical) {
                    unfinished.append(feed)
                }
            }
            open = unfinished
            // Something new came up: the caller starts over, and new data goes before old.
            if requestedWhileBusy { return }
        }
    }

    /// Sends the next older part of one feed, and only then remembers how far it got. A sync
    /// that is interrupted therefore resumes where it stopped, and nothing is skipped.
    /// Returns false once the feed has been sent to its beginning.
    private func sendOlder(_ feed: Feed, over connection: Connection, as delivery: Delivery) async throws -> Bool {
        let size = chunkSize
        let cursor = defaults.object(forKey: Key.cursor + feed.name) as? Date

        if case .totals(let metric) = feed {
            // An hour is one record, so this many days fill one request.
            // The cursor is set with the first totals, above. Without one there is nothing to go on.
            guard let end = cursor else { return false }
            let start = end.addingTimeInterval(-Double(size / 24) * 86400)
            let totals = try await health.hourlyTotals(metric, from: start, to: end)
            try await send(Batch(samples: totals), over: connection, as: delivery)
            defaults.set(start, forKey: Key.cursor + feed.name)
            if try await health.hasSamples(of: metric, before: start) { return true }
            defaults.set(true, forKey: Key.done + feed.name)
            return false
        }

        // First the anchor of this moment, so that whatever changes while the history is on its
        // way is picked up as new data. Health only gives it at the end of all there is.
        if !defaults.bool(forKey: Key.caughtUp + feed.name) {
            var anchor = loadAnchor(feed.name)
            while true {
                try Task.checkCancellation()
                let page = try await health.changes(feed, after: anchor, limit: 10_000, keep: false)
                if let next = page.anchor {
                    saveAnchor(next, feed.name)
                    anchor = next
                }
                if !page.hasMore { break }
            }
            defaults.set(true, forKey: Key.caughtUp + feed.name)
        }

        let page = try await health.history(feed, endingBy: cursor, limit: size)
        try await send(page.batch, over: connection, as: delivery)
        if let oldest = page.oldest {
            defaults.set(oldest, forKey: Key.cursor + feed.name)
        }
        if page.hasMore { return true }
        defaults.set(true, forKey: Key.done + feed.name)
        return false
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
