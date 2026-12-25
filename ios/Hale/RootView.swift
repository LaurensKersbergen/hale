import SwiftUI
import UIKit

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if model.connection == nil {
                PairView()
            } else {
                StatusView()
            }
        }
        .animation(.easeOut(duration: 0.4), value: model.connection)
        .sensoryFeedback(.success, trigger: model.connection) { old, new in old == nil && new != nil }
        // The pairing code on the server opens the app through a hale:// link.
        .onOpenURL { url in
            guard let link = PairingLink(url: url) else { return }
            Task { await model.pair(link) }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { await model.sync() }
        }
    }
}

// MARK: Connected

/// One glance says how it stands: the clover, a title and one line. Syncing needs nobody, so the
/// button only stands out when there is something to do. The rest is in the menu.
struct StatusView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isConfirmingDisconnect = false
    /// The history was completed while this screen was open: said once, until the next sync ends.
    @State private var finish = Finish.none
    /// Someone asked for this sync, so the button says how it goes.
    @State private var wasAsked = false
    /// The sync someone asked for went well: the button says so for a moment.
    @State private var isConfirming = false
    /// Most syncs are over in a moment. The words only change for one that takes longer: without
    /// this they would flicker every time the app opens.
    @State private var isSlow = false
    @State private var taps = 0
    @State private var successes = 0
    @State private var celebrations = 0

    private enum Finish {
        case none
        /// The history is complete, and the sync that did it is about to end.
        case ending
        case ended
    }

    private enum Status: Equatable {
        case sendingHistory, syncing
        case allSet, upToDate, unfinished
        case notStarted, interrupted, away, failed, noData

        var isGood: Bool { self == .allSet || self == .upToDate }
    }

    private var status: Status {
        if model.isSyncing {
            if model.history < 1 || finish == .ending { return .sendingHistory }
            if isSlow { return .syncing }
        }
        // The server has been away for a while. Nothing is lost, so this is not an error.
        if model.problem != nil { return model.unreachableSince != nil ? .away : .failed }
        if model.lastSync == nil { return model.unreachableSince != nil ? .interrupted : .notStarted }
        if !model.hasSentData { return .noData }
        if model.history < 1 { return .unfinished }
        return finish == .none ? .upToDate : .allSet
    }

    private var title: String {
        switch status {
        case .sendingHistory: return "Sending your history"
        case .syncing: return "Syncing"
        case .allSet: return "All set"
        case .upToDate: return "Up to date"
        case .unfinished: return "Not finished yet"
        case .notStarted: return "Ready to sync"
        case .interrupted, .away: return "Waiting to connect"
        case .failed: return "Could not sync"
        case .noData: return "No health data yet"
        }
    }

    private var detail: String {
        switch status {
        case .sendingHistory: return "Keep Olna open.\nThe first time takes a minute or two."
        case .syncing: return "Looking for new data"
        case .allSet: return "Your history is in Olna.\nNew data syncs by itself."
        case .upToDate: return "Synced \(lastSynced)"
        case .unfinished: return "Keep Olna open to send the rest of your history."
        case .notStarted: return "Tap Sync now to start."
        case .interrupted: return "Olna tries again by itself and carries on where it stopped."
        case .away, .failed: return model.problem ?? ""
        case .noData: return "In the Health app, tap your profile, then Apps › Olna. Turn on what you want to share, then tap Sync now."
        }
    }

    private var lastSynced: String {
        guard let lastSync = model.lastSync, Date().timeIntervalSince(lastSync) >= 60 else { return "just now" }
        return lastSync.formatted(.relative(presentation: .numeric))
    }

    /// How much of the clover has its colour: what is on the server.
    private var fill: Double {
        if model.history < 1 { return model.history }
        return model.isSyncing || status.isGood ? 1 : 0
    }

    var body: some View {
        CloverPage(fill: fill, isTurning: model.isSyncing, celebrations: celebrations, press: ask) {
            menu
        } words: {
            words
        } bottom: {
            button
        }
        .animation(.easeOut(duration: 0.25), value: status)
        .sensoryFeedback(.impact(weight: .light), trigger: taps)
        .sensoryFeedback(.success, trigger: successes)
        .task(id: model.isSyncing) {
            isSlow = false
            guard model.isSyncing else { return }
            try? await Task.sleep(for: .seconds(2))
            isSlow = !Task.isCancelled
        }
        .task(id: isConfirming) {
            guard isConfirming else { return }
            try? await Task.sleep(for: .seconds(1.6))
            isConfirming = false
        }
        .onChange(of: model.history) { old, new in
            finish = old < 1 && new == 1 ? .ending : .none
        }
        .onChange(of: model.isSyncing) { _, isSyncing in
            if !isSyncing { ended() }
        }
    }

    private func ask() {
        guard !model.isSyncing else { return }
        taps += 1
        wasAsked = true
        isConfirming = false
        Task { await model.sync() }
    }

    private func ended() {
        if finish == .ending {
            finish = .ended
            successes += 1
            celebrations += 1
        } else {
            finish = .none
            if wasAsked, status.isGood {
                successes += 1
                isConfirming = true
            }
        }
        if wasAsked || !status.isGood || finish == .ended {
            AccessibilityNotification.Announcement(title).post()
        }
        wasAsked = false
    }

    private var words: some View {
        VStack(spacing: 20) {
            ZStack(alignment: .top) {
                // The time since the last sync is in the text.
                TimelineView(.everyMinute) { _ in
                    CloverWords(title: title, detail: detail)
                }
                .id(status)
                .transition(.swap(reduceMotion: reduceMotion))
            }
            if status == .sendingHistory {
                Text(model.sent > 0 ? "\(model.sent.formatted()) readings sent" : "Reading Apple Health…")
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .contentTransition(.numericText(value: Double(model.sent)))
                    .animation(.default, value: model.sent)
                    .transition(.opacity)
            }
        }
    }

    // MARK: The button

    private enum Face: Hashable {
        case action(String), syncing, synced
    }

    private var face: Face {
        if model.isSyncing, wasAsked || isSlow { return .syncing }
        if isConfirming { return .synced }
        switch status {
        case .unfinished: return .action("Continue")
        case .interrupted, .away, .failed: return .action("Try again")
        default: return .action("Sync now")
        }
    }

    private var button: some View {
        // While the history is sent there is nothing to press.
        let isHidden = status == .sendingHistory
        return Button(action: ask) {
            ZStack {
                Group {
                    switch face {
                    case .action(let text): Text(text)
                    case .syncing: Text("Syncing…").foregroundStyle(.secondary)
                    case .synced: Label("Synced", systemImage: "checkmark")
                    }
                }
                .id(face)
                .transition(.swap(reduceMotion: reduceMotion))
            }
            .animation(.easeOut(duration: 0.2), value: face)
        }
        .buttonStyle(Capsuled(isProminent: !(status.isGood || status == .syncing || model.isSyncing)))
        // It keeps its place, so that nothing moves when a sync starts or ends.
        .opacity(isHidden ? 0 : 1)
        .allowsHitTesting(!isHidden)
        .accessibilityHidden(isHidden)
    }

    private var menu: some View {
        Menu {
            // The links open the server's own pages in the browser.
            if let server = model.connection?.server {
                Section("Syncs by itself to \(server.host ?? server.absoluteString)") {
                    Link(destination: server.appendingPathComponent("privacy")) {
                        Label("Privacy statement", systemImage: "hand.raised")
                    }
                    if let settings = URL(string: server.absoluteString + "/#/settings") {
                        Link(destination: settings) {
                            Label("Remove account and data", systemImage: "arrow.up.right")
                        }
                    }
                }
            }
            Button(role: .destructive) {
                isConfirmingDisconnect = true
            } label: {
                Label("Disconnect", systemImage: "iphone.slash")
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.secondary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .accessibilityLabel("More")
        // An alert, not a confirmation dialog: that one hangs from the menu button with an arrow,
        // which does not fit in the corner of the screen, and shows no Cancel.
        .alert("Disconnect this iPhone?", isPresented: $isConfirmingDisconnect) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive) { model.disconnect() }
        } message: {
            Text("This iPhone stops sending data. What is already in Olna stays there. To remove it, first choose Remove account and data in the menu.")
        }
    }
}
