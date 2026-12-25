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
    /// A sync is looking for what is new in Health. Over in a moment; what makes it "up to date".
    @Published private(set) var isCheckingNew = false
    /// A sync is sending the history from before pairing, after what is new is on its way.
    @Published private(set) var isSendingHistory = false
    /// The share of all kinds of data whose history is on the server to its beginning, 0 to 1.
    @Published private(set) var history = 0.0
    /// How far back the server has everything, for as long as some history is missing: the
    /// least far back of the kinds that are not complete yet. Nil once the history is complete.
    @Published private(set) var historyReach: Date?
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
    /// Set when something asks for a sync while one runs and the running pass may have missed
    /// what it asks for: one more pass follows.
    private var requestedWhileBusy = false
    /// What the running pass counts as its cause. A request that allows more takes its place.
    private var currentCause = SyncCause.appOpen
    /// Whether the running pass has decided about the history yet, and whether it sends it.
    private var historyDecided = false
    private var historyAllowed = false
    /// When the running pass started looking for what is new.
    private var newCheckedAt = Date.distantPast
    /// The person pressed Sync now while the history was being sent: look for what is new at once.
    private var newWanted = false
    /// Background tasks that wait for the sync that was running when they started.
    private var waiting: [UUID: CheckedContinuation<Void, Never>] = [:]
    private var backgroundTime = UIBackgroundTaskIdentifier.invalid
    /// How long a window of each feed's history is, learnt from how full the previous one was.
    private var spans: [String: TimeInterval] = [:]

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

    /// Parts of the history under way at the same time, each read from Health and then sent, so
    /// that neither Health, nor turning samples into records, nor the network waits for the
    /// others. Fewer in the background, where iOS allows less memory.
    private var lanes: Int {
        UIApplication.shared.applicationState == .active ? 6 : 2
    }
    /// About how many records one part of the history holds. Parts are windows of time, sized
    /// from how dense the previous window was; a window that turns out fuller is read in pages
    /// of this size and sent in requests of chunkSize.
    private static let partSize = 5000
    /// New data first: while the history is sent, a request from Health to look for new data
    /// waits at most this long.
    private static let newDataPatience: TimeInterval = 60
    /// The history counts as recent once every kind is on the server this far back. From then
    /// on the app says it is up to date, and sends the rest without asking anyone to wait.
    static let recentHistory: TimeInterval = 14 * 86400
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

    #if DEBUG
    /// Shows one state of the screen without Health or a server, for screenshots in the Simulator:
    /// launch with `-preview sending|adding|rest|unfinished|done`. Nothing is stored, and no sync runs.
    private(set) var isPreview = false

    func preview(_ state: String) {
        isPreview = true
        connection = Connection(server: URL(string: "https://olna.example")!, token: "preview")
        hasSentData = true
        lastSync = Date()
        problem = nil
        let september = Calendar.current.date(byAdding: .month, value: -15, to: Date())
        switch state {
        case "sending":
            isSyncing = true
            isSendingHistory = true
            history = 0.4
            historyReach = Date().addingTimeInterval(-3 * 86400)
            sent = 31_034
        case "adding":
            isSyncing = true
            isSendingHistory = true
            history = 0.99
            historyReach = september
            sent = 31_034
        case "rest":
            history = 0.99
            historyReach = september
        case "unfinished":
            history = 0.4
            historyReach = Date().addingTimeInterval(-3 * 86400)
        default:
            history = 1
            historyReach = nil
        }
    }
    #endif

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
        let open = Feed.all.filter { !defaults.bool(forKey: Key.done + $0.name) }
        history = Double(Feed.all.count - open.count) / Double(Feed.all.count)
        let now = Date()
        historyReach = open.isEmpty ? nil : open.map { (defaults.object(forKey: Key.cursor + $0.name) as? Date) ?? now }.max()
    }

    /// Every kind of data is on the server for at least the last two weeks, or completely: enough
    /// for a briefing and its usual ranges. The rest is history that can follow quietly.
    var hasRecentHistory: Bool {
        guard let reach = historyReach else { return history == 1 }
        return reach <= Date().addingTimeInterval(-AppModel.recentHistory)
    }

    /// Sync now, pressed by the person. While the history is being sent the running sync first
    /// looks for what is new, then carries on.
    func syncNow() async {
        if isSyncing {
            guard !isCheckingNew else { return }
            requestedWhileBusy = true
            newWanted = true
            return
        }
        await sync(.appOpen)
    }

    /// Sends everything that is new since the last sync, then carries on with the history when
    /// that is allowed (see above). Safe to call as often as you like: there is one sync at a
    /// time, and calls that arrive while it runs are folded into one extra pass.
    func sync(_ cause: SyncCause = .appOpen) async {
        guard connection != nil else { return }
        #if DEBUG
        if isPreview { return }
        #endif
        if isSyncing {
            fold(cause)
            // A background task is over when this function returns: it waits for the sync that
            // does its work. Health must hear back at once, and the rest has nothing to wait for.
            if cause == .backgroundProcessing || cause == .backgroundRefresh {
                await waitForSync(cause)
            }
            return
        }

        isSyncing = true
        currentCause = cause
        historyDecided = false
        historyAllowed = false
        beginBackgroundTime()
        defer {
            isSyncing = false
            isCheckingNew = false
            isSendingHistory = false
            newWanted = false
            endBackgroundTime()
            let waiters = waiting.values
            waiting = [:]
            for waiter in waiters { waiter.resume() }
        }

        do {
            try await health.authorize()
        } catch {
            problem = error.localizedDescription
            return
        }
        // From here on iOS wakes the app when Health receives new data.
        health.observe { [weak self] in
            await self?.sync(.observer)
        }

        repeat {
            // Read again for every pass: the person may have paired with another server since.
            guard let connection else { return }
            requestedWhileBusy = false
            newWanted = false
            historyDecided = false
            historyAllowed = false
            do {
                try await sendEverythingNew(over: connection)
                problem = nil
                serverBack()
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
        if currentCause == .observer, historyRemains, mayContinueHistory(.appOpen) {
            Task { await self.sync(.appOpen) }
        }
    }

    /// A request for a sync while one runs. The running pass reads everything that is new, so
    /// opening the app, unlocking it or the network coming back ask for nothing it does not do,
    /// unless they allow it to send the history and it does not. Only Health saying that it has
    /// new data needs another look, which may have been passed already.
    private func fold(_ cause: SyncCause) {
        if cause == .observer {
            requestedWhileBusy = true
            return
        }
        guard mayContinueHistory(cause), !(historyDecided && historyAllowed) else { return }
        if !mayContinueHistory(currentCause) { currentCause = cause }
        // Decided against it already: one more pass, which sends it.
        if historyDecided { requestedWhileBusy = true }
    }

    /// Returns once the running sync is over, or once the task waiting for it is cancelled
    /// because iOS wants its time back. The history it asked for then stops as well.
    private func waitForSync(_ cause: SyncCause) async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if Task.isCancelled { continuation.resume() } else { waiting[id] = continuation }
            }
        } onCancel: {
            Task { @MainActor in self.letGo(id, cause) }
        }
    }

    private func letGo(_ id: UUID, _ cause: SyncCause) {
        if cause == .backgroundProcessing, currentCause == .backgroundProcessing { currentCause = .observer }
        waiting.removeValue(forKey: id)?.resume()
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
                ? "No answer since \(time). Olna syncs once you are on the same Wi\u{2011}Fi as your server.\n\(Server.localNetworkHelp)"
                : "No answer since \(time). Olna syncs as soon as it can connect again."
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

    private func sendEverythingNew(over connection: Connection) async throws {
        let cause = currentCause
        let session = UUID().uuidString
        let live = Delivery(historical: false, cause: cause, session: session)

        isCheckingNew = true
        newCheckedAt = Date()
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

        // What is new is on the server: the app is up to date from here, whatever history follows.
        guard self.connection == connection else { throw Superseded() }
        lastSync = Date()
        defaults.set(lastSync, forKey: Key.lastSync)
        problem = nil
        serverBack()
        measureHistory()
        isCheckingNew = false

        // A request that came in meanwhile may allow the history where this pass did not.
        let historical = Delivery(historical: true, cause: currentCause, session: session)
        try await sendHistory(over: connection, as: historical)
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

    /// One feed's history: windows of time, newest first, several read and sent at once. Progress
    /// is the start of the oldest window that is stored with every newer one: a window can arrive
    /// before one that was started before it, and then does not count yet.
    @MainActor
    private final class Place {
        enum State {
            /// The anchor of this moment, or the newest sample, is still to be found.
            case unprepared, preparing
            case ready
            /// Every window there is has been started.
            case started
        }

        var state: State
        /// Where the next window ends. Nil before the first one: that one has no end, so that a
        /// sample dated in the future is not left out.
        var cursor: Date?
        /// Where the newest sample ends: the first window reaches back from there.
        var top: Date?
        /// How long the next window is.
        var span: TimeInterval
        /// Hourly totals come in windows of a fixed number of days.
        let isFixed: Bool
        private var parts: [(id: Int, start: Date, isLast: Bool?, isStored: Bool)] = []
        private var count = 0

        static let shortest: TimeInterval = 3600
        static let longest: TimeInterval = 2 * 365 * 86400

        init(state: State, cursor: Date?, span: TimeInterval, isFixed: Bool) {
            self.state = state
            self.cursor = cursor
            self.span = span
            self.isFixed = isFixed
        }

        /// Starts the next older window.
        func next() -> (id: Int, start: Date, end: Date?, span: TimeInterval) {
            let end = cursor
            let start = (end ?? top ?? Date()).addingTimeInterval(-span)
            cursor = start
            count += 1
            parts.append((count, start, nil, false))
            return (count, start, end, span)
        }

        /// A window was read. The next ones are sized so that they hold about `target` records.
        func read(_ id: Int, found: Int, isLast: Bool, length: TimeInterval, target: Int) {
            if let index = parts.firstIndex(where: { $0.id == id }) { parts[index].isLast = isLast }
            if isLast { state = .started }
            guard !isFixed else { return }
            let ideal = found == 0 ? span * 4 : length * Double(target) / Double(found)
            span = min(max(ideal, span / 4, Place.shortest), span * 4, Place.longest)
        }

        /// The server has this window. Returns how far everything is stored without a gap.
        func stored(_ id: Int) -> (cursor: Date, isDone: Bool)? {
            guard let index = parts.firstIndex(where: { $0.id == id }) else { return nil }
            parts[index].isStored = true
            var reached: (cursor: Date, isDone: Bool)?
            while let first = parts.first, first.isStored {
                parts.removeFirst()
                reached = (first.start, first.isLast == true)
                // Windows older than the last one hold nothing.
                if first.isLast == true {
                    parts.removeAll()
                    break
                }
            }
            return reached
        }
    }

    /// The newest window of every kind first, one window per kind in turn, so that the last weeks
    /// of everything are on the server long before the first year of anything. A few windows are
    /// read and sent at the same time. Progress is remembered once the server has a window and all
    /// newer ones of its kind, so a sync that is interrupted resumes where it stopped, and nothing
    /// is skipped. Something new in Health interrupts it after a while: new data goes first.
    private func sendHistory(over connection: Connection, as delivery: Delivery) async throws {
        var open = Feed.all.filter { !defaults.bool(forKey: Key.done + $0.name) }
        historyDecided = true
        historyAllowed = !open.isEmpty && mayContinueHistory(currentCause)
        guard historyAllowed else { return }

        // A phone that locks itself halfway stops the sync: iOS suspends the app, and Health
        // cannot be read. This only holds while the app is on the screen.
        UIApplication.shared.isIdleTimerDisabled = true
        isSendingHistory = true
        defer {
            UIApplication.shared.isIdleTimerDisabled = false
            isSendingHistory = false
        }

        var places: [String: Place] = [:]
        func place(_ feed: Feed) -> Place {
            if let known = places[feed.name] { return known }
            let cursor = defaults.object(forKey: Key.cursor + feed.name) as? Date
            let made: Place
            if case .totals = feed {
                // An hour is one record, so this many days fill one part. The cursor is set with
                // the first totals, above. Without one there is nothing to go on.
                made = Place(state: cursor == nil ? .started : .ready, cursor: cursor, span: Double(AppModel.partSize / 24) * 86400, isFixed: true)
                if cursor == nil {
                    defaults.set(true, forKey: Key.done + feed.name)
                    measureHistory()
                }
            } else {
                let prepared = defaults.bool(forKey: Key.caughtUp + feed.name) && cursor != nil
                made = Place(state: prepared ? .ready : .unprepared, cursor: cursor, span: spans[feed.name] ?? 86400, isFixed: false)
            }
            places[feed.name] = made
            return made
        }
        var turn = 0

        try await withThrowingTaskGroup(of: Void.self) { group in
            var running = 0
            while true {
                try Task.checkCancellation()
                if running >= lanes {
                    try await group.next()
                    running -= 1
                    continue
                }
                guard self.connection == connection else { throw Superseded() }
                // New data goes before old: Sync now at once, Health after a while.
                let newDataWaits = requestedWhileBusy && (newWanted || Date().timeIntervalSince(newCheckedAt) >= AppModel.newDataPatience)
                if newDataWaits || !mayContinueHistory(currentCause) { break }
                open.removeAll { defaults.bool(forKey: Key.done + $0.name) }

                // The next kind in turn that has something to start.
                var picked: (Feed, Place)?
                for step in 0..<open.count {
                    let feed = open[(turn + step) % open.count]
                    let candidate = place(feed)
                    if candidate.state == .unprepared || candidate.state == .ready {
                        picked = (feed, candidate)
                        turn = (turn + step + 1) % max(open.count, 1)
                        break
                    }
                }
                guard let (feed, place) = picked else {
                    // Everything there is has been started: wait for what is under way.
                    if running == 0 { break }
                    try await group.next()
                    running -= 1
                    continue
                }
                running += 1

                if place.state == .unprepared {
                    place.state = .preparing
                    group.addTask { try await self.prepare(feed, at: place, over: connection) }
                    continue
                }
                let window = place.next()
                group.addTask { try await self.sendWindow(window, of: feed, at: place, over: connection, as: delivery) }
            }
            try await group.waitForAll()
        }
    }

    /// Reads one window, sends it, and remembers that the server has it.
    private func sendWindow(_ window: (id: Int, start: Date, end: Date?, span: TimeInterval), of feed: Feed, at place: Place, over connection: Connection, as delivery: Delivery) async throws {
        let (batch, hasMore) = try await read(feed, from: window.start, to: window.end)
        guard self.connection == connection else { throw Superseded() }
        place.read(window.id, found: batch.count, isLast: !hasMore, length: window.span, target: AppModel.partSize)
        if !place.isFixed { spans[feed.name] = place.span }
        try await send(batch, over: connection, as: delivery)
        try store(window.id, of: feed, at: place, over: connection)
    }

    /// Finds where a feed's history starts: first the anchor of this moment, so that whatever
    /// changes while the history is on its way is picked up as new data (Health only gives it at
    /// the end of all there is), then the newest sample, which the first window reaches back from.
    private func prepare(_ feed: Feed, at place: Place, over connection: Connection) async throws {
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
        if place.cursor == nil {
            let newest = try await health.newestEnd(feed)
            guard self.connection == connection else { throw Superseded() }
            guard let newest else {
                // Nothing of this kind in Health: its history is complete.
                place.state = .started
                defaults.set(true, forKey: Key.done + feed.name)
                measureHistory()
                return
            }
            place.top = newest
        }
        place.state = .ready
    }

    /// Reads one window of a feed's history: what ended after `start` and at or before `end`
    /// (no end: up to now and beyond). The second value is false once Health holds nothing older.
    private func read(_ feed: Feed, from start: Date, to end: Date?) async throws -> (Batch, Bool) {
        if case .totals(let metric) = feed {
            let totals = try await health.hourlyTotals(metric, from: start, to: end ?? Date())
            // A sample that straddles the start has a share in the hour before it: that counts.
            return (Batch(samples: totals), try await health.hasSamples(of: metric.type, before: start, options: []))
        }
        var batch = Batch()
        var cursor = end
        // A window that turns out fuller than expected is read in pages, newest first.
        while true {
            try Task.checkCancellation()
            let page = try await health.history(feed, endingBy: cursor, from: start, limit: AppModel.partSize)
            batch.append(page.batch)
            guard page.hasMore, let oldest = page.oldest else { break }
            cursor = oldest
        }
        return (batch, try await health.hasSamples(of: feed.sampleType, before: start))
    }

    /// Remembers that the server has a window.
    private func store(_ part: Int, of feed: Feed, at place: Place, over connection: Connection) throws {
        guard self.connection == connection else { throw Superseded() }
        guard let reached = place.stored(part) else { return }
        defaults.set(reached.cursor, forKey: Key.cursor + feed.name)
        if reached.isDone { defaults.set(true, forKey: Key.done + feed.name) }
        measureHistory()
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
