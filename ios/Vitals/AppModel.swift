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
    private var syncRequestedWhileBusy = false
    private var backgroundTime = UIBackgroundTaskIdentifier.invalid

    private enum Key {
        static let lastSync = "lastSync"
        static let hasSentData = "hasSentData"
        static let totalsThrough = "totalsThrough"
        static let anchorPrefix = "anchor."
    }

    /// The first sync goes this far back; the server keeps about three years.
    private var historyStart: Date {
        Calendar.current.date(byAdding: .year, value: -3, to: Date()) ?? Date(timeIntervalSinceNow: -3 * 365 * 86400)
    }

    private init() {
        connection = ConnectionStore.load()
        lastSync = defaults.object(forKey: Key.lastSync) as? Date
        hasSentData = defaults.bool(forKey: Key.hasSentData)
    }

    func launch() {
        guard connection != nil else { return }
        Task { await sync() }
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

    func disconnect() {
        ConnectionStore.delete()
        forgetProgress()
        connection = nil
        problem = nil
    }

    /// A new server starts from nothing, so everything is sent again.
    private func forgetProgress() {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(Key.anchorPrefix) {
            defaults.removeObject(forKey: key)
        }
        defaults.removeObject(forKey: Key.totalsThrough)
        defaults.removeObject(forKey: Key.lastSync)
        defaults.removeObject(forKey: Key.hasSentData)
        lastSync = nil
        hasSentData = false
    }

    // MARK: Sync

    /// Sends everything that is new since the last sync. Safe to call as often as you like:
    /// calls that arrive while a sync runs are folded into one extra pass.
    func sync() async {
        guard let connection else { return }
        if isSyncing {
            syncRequestedWhileBusy = true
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
        // From here on iOS wakes the app when Health receives new data, about once an hour.
        await health.observe { [weak self] in
            await self?.sync()
        }

        repeat {
            syncRequestedWhileBusy = false
            do {
                try await sendEverythingNew(over: connection)
                problem = nil
                lastSync = Date()
                defaults.set(lastSync, forKey: Key.lastSync)
            } catch VitalsError.revoked {
                disconnect()
                problem = VitalsError.revoked.localizedDescription
                return
            } catch let error as HKError where error.code == .errorDatabaseInaccessible {
                // The phone is locked: Health is encrypted until it is unlocked again.
                return
            } catch {
                problem = error.localizedDescription
                return
            }
        } while syncRequestedWhileBusy
    }

    /// Gives a sync that is under way a little time to finish when the app goes to the background.
    /// When iOS says the time is up it has to be given back: an app that holds on to it is
    /// terminated, while one that lets go is suspended and carries on the next time it runs.
    private func beginBackgroundTime() {
        backgroundTime = UIApplication.shared.beginBackgroundTask(withName: "Vitals sync") { [weak self] in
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
        let since = historyStart

        // Steps and exercise minutes: hourly totals, re-sent for the last few days because
        // an Apple Watch can deliver its data to the phone hours after the fact.
        let now = Date()
        let through = defaults.object(forKey: Key.totalsThrough) as? Date
        let from = through.map { max($0.addingTimeInterval(-3 * 86400), since) } ?? since
        for metric in Metric.all where metric.summed {
            activity = metric.title
            let totals = try await health.hourlyTotals(metric, from: from, to: now)
            try await send(Batch(samples: totals), over: connection)
        }
        defaults.set(now, forKey: Key.totalsThrough)

        // Everything else: only what was added to Health since the previous sync.
        for metric in Metric.all where !metric.summed {
            activity = metric.title
            try await sendPages(named: metric.identifier.rawValue, over: connection) { anchor in
                try await self.health.readings(metric, after: anchor, since: since)
            }
        }
        activity = "sleep"
        try await sendPages(named: "sleep", over: connection) { anchor in
            try await self.health.sleep(after: anchor, since: since)
        }
        activity = "workouts"
        try await sendPages(named: "workouts", over: connection) { anchor in
            try await self.health.workouts(after: anchor, since: since)
        }
    }

    /// Reads one page, sends it, and only then remembers how far it got. A sync that is
    /// interrupted therefore resumes where it stopped, and nothing is skipped.
    private func sendPages(
        named name: String,
        over connection: Connection,
        read: (HKQueryAnchor?) async throws -> HealthReader.Page
    ) async throws {
        var anchor = loadAnchor(name)
        while true {
            let page = try await read(anchor)
            try await send(page.batch, over: connection)
            guard let next = page.anchor else { return }
            saveAnchor(next, name)
            anchor = next
            if !page.hasMore { return }
        }
    }

    private func send(_ batch: Batch, over connection: Connection) async throws {
        var samples = batch.samples[...]
        var workouts = batch.workouts[...]
        while !samples.isEmpty || !workouts.isEmpty {
            let part = Batch(samples: Array(samples.prefix(HealthReader.pageSize)), workouts: Array(workouts.prefix(HealthReader.pageSize)))
            samples = samples.dropFirst(part.samples.count)
            workouts = workouts.dropFirst(part.workouts.count)
            try await Server.send(part, over: connection)
            if !hasSentData {
                hasSentData = true
                defaults.set(true, forKey: Key.hasSentData)
            }
        }
    }

    private func loadAnchor(_ name: String) -> HKQueryAnchor? {
        guard let data = defaults.data(forKey: Key.anchorPrefix + name) else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }

    private func saveAnchor(_ anchor: HKQueryAnchor, _ name: String) {
        guard let data = try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true) else { return }
        defaults.set(data, forKey: Key.anchorPrefix + name)
    }
}
