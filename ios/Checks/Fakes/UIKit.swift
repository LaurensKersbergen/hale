// A stand-in for the few UIKit calls the app's sync code makes.
import Foundation

public struct UIBackgroundTaskIdentifier: Hashable, Sendable {
    public var rawValue: Int
    public static let invalid = Self(rawValue: 0)
}
@MainActor open class UIApplication: NSObject {
    public static let shared = UIApplication()
    public enum State: Int, Sendable { case active, inactive, background }
    /// The checks set this to put the app in the background.
    public var applicationState = State.active
    /// True keeps the screen on. How often it was switched on is what the checks look at.
    public var isIdleTimerDisabled = false { didSet { if isIdleTimerDisabled { keptAwake += 1 } } }
    public private(set) var keptAwake = 0
    private var handlers: [Int: @MainActor @Sendable () -> Void] = [:]
    private var issued = 0
    /// Background tasks that were begun and not ended yet.
    public private(set) var openTasks: Set<Int> = []

    public func beginBackgroundTask(withName taskName: String?, expirationHandler handler: (@MainActor @Sendable () -> Void)? = nil) -> UIBackgroundTaskIdentifier {
        issued += 1
        openTasks.insert(issued)
        handlers[issued] = handler
        return UIBackgroundTaskIdentifier(rawValue: issued)
    }

    public func endBackgroundTask(_ identifier: UIBackgroundTaskIdentifier) {
        openTasks.remove(identifier.rawValue)
        handlers[identifier.rawValue] = nil
    }

    /// What iOS does when background time runs out: it calls the handler of every open task.
    /// An app that leaves a task open after this is terminated instead of suspended.
    public func expireBackgroundTasks() {
        for id in openTasks.sorted() { handlers[id]?() }
    }
}
@MainActor open class UIDevice: NSObject {
    public static let current = UIDevice()
    public var name: String { "iPhone" }
}
