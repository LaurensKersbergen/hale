import BackgroundTasks
import Foundation
import Network
import UIKit

// The same names are listed in project.yml; iOS refuses a task that is not listed there.
private enum TaskName {
    static let refresh = "dev.hale.app.refresh"
    static let processing = "dev.hale.app.processing"
}

/// Everything besides Apple Health that starts a sync. Health wakes the app when it has new
/// data, but not reliably: it skips wake-ups while the phone is locked or in Low Power Mode.
/// Each of these is one more chance to catch up, and each sync says which one it was.
@MainActor
final class Wakeups {
    static let shared = Wakeups()

    private let network = NWPathMonitor()
    /// Starts true so that the first report of the network is not taken for its return.
    private var online = true
    private var started = false
    private var observers: [NSObjectProtocol] = []

    private init() {}

    func start() {
        guard !started else { return }
        started = true

        Wakeups.listen(to: network)

        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in await AppModel.shared.sync(.appOpen) }
        })
        // Health is encrypted while the phone is locked. This is the moment it can be read again.
        observers.append(center.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in await AppModel.shared.sync(.unlock) }
        })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in Wakeups.shared.schedule() }
        })
    }

    /// iOS calls these handlers on threads of its own, so they are set up outside the main actor.
    nonisolated private static func listen(to network: NWPathMonitor) {
        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: TaskName.refresh, using: nil) { task in
            Wakeups.run(task, cause: .backgroundRefresh)
        }
        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: TaskName.processing, using: nil) { task in
            Wakeups.run(task, cause: .backgroundProcessing)
        }
        network.pathUpdateHandler = { path in
            let reachable = path.status == .satisfied
            Task { @MainActor in Wakeups.shared.networkChanged(reachable) }
        }
        network.start(queue: DispatchQueue(label: "dev.hale.network"))
    }

    /// Asks iOS for time in the background: a short task every now and then, and a longer one
    /// when the phone is idle, which is when the history gets sent. iOS picks the moments.
    func schedule() {
        guard AppModel.shared.connection != nil else { return }
        let refresh = BGAppRefreshTaskRequest(identifier: TaskName.refresh)
        refresh.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(refresh)

        let processing = BGProcessingTaskRequest(identifier: TaskName.processing)
        processing.requiresNetworkConnectivity = true
        processing.requiresExternalPower = false
        try? BGTaskScheduler.shared.submit(processing)
    }

    private func networkChanged(_ reachable: Bool) {
        let returned = reachable && !online
        online = reachable
        if returned {
            Task { await AppModel.shared.sync(.network) }
        }
    }

    /// Runs one sync inside a background task. When iOS says the time is up the sync is
    /// cancelled between two requests and the task is handed back, or iOS ends the app.
    nonisolated private static func run(_ task: BGTask, cause: SyncCause) {
        let work = Task { @MainActor in
            // A task runs once: ask for the next one first, in case this one is cut short.
            Wakeups.shared.schedule()
            await AppModel.shared.sync(cause)
        }
        task.expirationHandler = { work.cancel() }
        Task {
            await work.value
            task.setTaskCompleted(success: !work.isCancelled)
        }
    }
}
