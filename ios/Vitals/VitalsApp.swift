import SwiftUI
import UIKit

@main
struct VitalsApp: App {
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
        AppModel.shared.launch()
        return true
    }
}
