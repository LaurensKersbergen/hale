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
        #if DEBUG
        // Screenshots of the screen's states in the Simulator (AppModel.preview).
        if let index = CommandLine.arguments.firstIndex(of: "-preview"), index + 1 < CommandLine.arguments.count {
            AppModel.shared.preview(CommandLine.arguments[index + 1])
            return true
        }
        #endif
        Wakeups.shared.start()
        AppModel.shared.launch()
        return true
    }
}
