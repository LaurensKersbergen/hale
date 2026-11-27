// A stand-in for the few UIKit calls the app's sync code makes.
import Foundation

public struct UIBackgroundTaskIdentifier: Hashable, Sendable {
    public var rawValue: Int
    public static let invalid = Self(rawValue: 0)
}
@MainActor open class UIApplication: NSObject {
    public static let shared = UIApplication()
    public func beginBackgroundTask(withName taskName: String?, expirationHandler handler: (@MainActor @Sendable () -> Void)? = nil) -> UIBackgroundTaskIdentifier { .invalid }
    public func endBackgroundTask(_ identifier: UIBackgroundTaskIdentifier) {}
}
@MainActor open class UIDevice: NSObject {
    public static let current = UIDevice()
    public var name: String { "iPhone" }
}
