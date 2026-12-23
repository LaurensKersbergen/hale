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
        .animation(.default, value: model.connection)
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

/// The app's mark: a pulse line on the accent colour.
struct Mark: View {
    let size: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.23, style: .continuous)
            .fill(Color.accentColor)
            .frame(width: size, height: size)
            .overlay {
                Image(systemName: "waveform.path.ecg")
                    .font(.system(size: size * 0.5, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .accessibilityHidden(true)
    }
}

// MARK: Connected

struct StatusView: View {
    @EnvironmentObject private var model: AppModel
    @State private var isConfirmingDisconnect = false

    private struct Summary {
        let symbol: String
        let tint: Color
        let title: String
        let detail: String
    }

    private var summary: Summary {
        if model.isSyncing {
            let sending = model.activity.map { "Sending \($0)…" } ?? "Reading Apple Health…"
            if !model.hasSentData {
                return Summary(symbol: "arrow.triangle.2.circlepath", tint: .accentColor, title: "Sending your history", detail: "\(sending)\nThe first time takes a minute or two. Keep Olna open.")
            }
            return Summary(symbol: "arrow.triangle.2.circlepath", tint: .accentColor, title: "Syncing", detail: sending)
        }
        // The server has been away for a while. Nothing is lost, so this is not an error.
        if let problem = model.problem, model.unreachableSince != nil {
            return Summary(symbol: "clock.arrow.circlepath", tint: .secondary, title: "Waiting for your server", detail: problem)
        }
        if let problem = model.problem {
            return Summary(symbol: "exclamationmark", tint: .orange, title: "Could not sync", detail: problem)
        }
        if model.lastSync != nil, !model.hasSentData {
            return Summary(symbol: "questionmark", tint: .orange, title: "Health shared no data", detail: "Allow Olna to read your data in Settings › Health › Data Access & Devices › Olna, then sync again.")
        }
        if model.lastSync != nil {
            return Summary(symbol: "checkmark", tint: .green, title: "Up to date", detail: "Olna syncs by itself about once an hour, whenever your iPhone has been unlocked.")
        }
        return Summary(symbol: "ellipsis", tint: .secondary, title: "Waiting for the first sync", detail: "Tap Sync now to start.")
    }

    var body: some View {
        let state = summary
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Mark(size: 28)
                Text("Olna").font(.headline)
                Spacer()
            }

            Spacer()

            Circle()
                .fill(state.tint.opacity(0.14))
                .frame(width: 88, height: 88)
                .overlay {
                    Image(systemName: state.symbol)
                        .font(.system(size: 34, weight: .semibold))
                        .foregroundStyle(state.tint)
                }
                .accessibilityHidden(true)
            Text(state.title)
                .font(.title2.weight(.semibold))
                .padding(.top, 20)
            Text(state.detail)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 6)
                .padding(.horizontal, 12)

            Spacer()

            VStack(spacing: 0) {
                LabeledContent("Server", value: model.connection?.server.host ?? "")
                    .padding(.vertical, 12)
                Divider()
                LabeledContent("Last sync") {
                    if let lastSync = model.lastSync {
                        Text("\(lastSync, style: .relative) ago")
                    } else {
                        Text("Never")
                    }
                }
                .padding(.vertical, 12)
            }
            .font(.subheadline)
            .padding(.horizontal, 16)
            .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

            Button {
                Task { await model.sync() }
            } label: {
                Text("Sync now").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.isSyncing)
            .padding(.top, 16)

            Button("Disconnect", role: .destructive) {
                isConfirmingDisconnect = true
            }
            .font(.subheadline)
            .padding(.top, 16)

            // Both open the server's own pages in the browser.
            if let server = model.connection?.server {
                HStack(spacing: 20) {
                    Link("Privacy statement", destination: server.appendingPathComponent("privacy"))
                    if let settings = URL(string: server.absoluteString + "/#/settings") {
                        Link("Remove account and data", destination: settings)
                    }
                }
                .font(.footnote)
                .padding(.top, 20)
            }
        }
        .padding(24)
        .confirmationDialog(
            "Disconnect this iPhone?",
            isPresented: $isConfirmingDisconnect,
            titleVisibility: .visible
        ) {
            Button("Disconnect", role: .destructive) { model.disconnect() }
        } message: {
            Text("Olna stops sending data. What is already on your server stays there. To remove it, choose Remove account and data.")
        }
    }
}
