import SwiftUI
import UIKit

@main
struct HaleApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(AppModel.shared)
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // iOS also starts the app in the background when new health data arrives, so the
        // observers have to be registered here rather than when a screen appears.
        // The other wake-ups have the same deadline: iOS only accepts handlers for background
        // tasks until the app has finished launching.
        Wakeups.shared.start()
        AppModel.shared.launch()
        return true
    }
}
