import AVFoundation
import SwiftUI
import Vision
import VisionKit

/// The first screen: what to do, and one button that does it.
struct PairView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sheet: Sheet?
    /// What was scanned or typed in a sheet that is closing.
    @State private var entered: PairingLink?
    /// The clover pours itself in once, as a hello.
    @State private var hasArrived = false
    @State private var isArriving = false

    private enum Sheet: Identifiable {
        case scan, type, sent
        var id: Self { self }
    }

    private enum Status: Equatable {
        case welcome, connecting, disconnected, failed
    }

    private var status: Status {
        if model.isPairing { return .connecting }
        guard let problem = model.problem else { return .welcome }
        return problem == HaleError.revoked.localizedDescription ? .disconnected : .failed
    }

    private var title: String {
        switch status {
        case .welcome: return "Welcome to Olna"
        case .connecting: return "Connecting"
        case .disconnected: return "Disconnected"
        case .failed: return "Could not connect"
        }
    }

    private var detail: String {
        switch status {
        case .welcome: return "On your computer, open Olna in the browser and choose Pair iPhone."
        case .connecting: return "Just a moment"
        case .disconnected, .failed: return model.problem ?? ""
        }
    }

    var body: some View {
        CloverPage(
            fill: hasArrived && (status == .welcome || status == .connecting) ? 1 : 0,
            isTurning: isArriving || model.isPairing,
            press: { if !model.isPairing { sheet = .scan } }
        ) {
            EmptyView()
        } words: {
            ZStack(alignment: .top) {
                CloverWords(title: title, detail: detail)
                    .id(status)
                    .transition(.swap(reduceMotion: reduceMotion))
            }
        } bottom: {
            actions
                // They keep their place while there is nothing to press.
                .opacity(model.isPairing ? 0 : 1)
                .allowsHitTesting(!model.isPairing)
                .accessibilityHidden(model.isPairing)
        }
        .animation(.easeOut(duration: 0.25), value: status)
        .sensoryFeedback(.error, trigger: model.problem) { _, problem in problem != nil }
        .onChange(of: status) {
            AccessibilityNotification.Announcement(title).post()
        }
        .task {
            hasArrived = true
            isArriving = true
            try? await Task.sleep(for: .seconds(0.5))
            isArriving = false
        }
        .sheet(item: $sheet, onDismiss: pairWithEntered) { sheet in
            switch sheet {
            case .scan: ScanSheet(onLink: enter) { self.sheet = .type }
            case .type: ManualSheet(onLink: enter)
            case .sent: SentSheet()
            }
        }
    }

    private var actions: some View {
        VStack(spacing: 4) {
            Button {
                sheet = .scan
            } label: {
                Label("Scan pairing code", systemImage: "qrcode.viewfinder")
            }
            .buttonStyle(Capsuled(isProminent: true))

            Button("Enter the code by hand") { sheet = .type }
                .buttonStyle(Quiet())

            Button {
                sheet = .sent
            } label: {
                Text("You choose which health data Olna sends.\n\(Text("What is sent").underline())")
                    .font(.footnote)
            }
            .buttonStyle(Quiet())
        }
    }

    private func enter(_ link: PairingLink) {
        entered = link
        sheet = nil
    }

    /// Pairing leads straight to the Health permission screen, and iOS cannot show that
    /// while a sheet is still closing. So pairing starts once the sheet is gone.
    private func pairWithEntered() {
        guard let link = entered else { return }
        entered = nil
        Task { await model.pair(link) }
    }
}

/// Words that can be pressed, with room for a finger.
private struct Quiet: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
            .animation(.easeOut(duration: 0.16), value: configuration.isPressed)
    }
}

// MARK: What is sent

private struct SentSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SheetPage(title: "What is sent") {
            Text("Olna sends your Apple Health data to the server you pair with, and nowhere else: sleep, workouts, meals and every other kind you allow. That includes the cycle log and pregnancy, if you allow those. Olna also sends which app and which kind of device a reading came from.")
            Text("You choose right after pairing, on the Health permission screen. What you do not allow stays on this iPhone.")
            Text("To read the privacy statement, open Olna in your browser and add /privacy to the address.")
        } bottom: {
            Button("Done") { dismiss() }
                .buttonStyle(Capsuled(isProminent: false))
        }
        .presentationDetents([.fraction(0.65), .large])
    }
}

/// A title, something to read or fill in, and one button.
private struct SheetPage<Content: View, Bottom: View>: View {
    let title: String
    @ViewBuilder let content: Content
    @ViewBuilder let bottom: Bottom

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(title)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Color.primary)
                    .accessibilityAddTraits(.isHeader)
                content
            }
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
            .padding(.top, 12)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            bottom
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                // Text that scrolls ends above the button, not behind it.
                .background(Color(uiColor: .systemBackground))
        }
        .presentationDragIndicator(.visible)
        // Not glass: the black button on the screen behind would show through the text.
        .presentationBackground(Color(uiColor: .systemBackground))
    }
}

// MARK: Scan

private struct ScanSheet: View {
    let onLink: (PairingLink) -> Void
    let onType: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    /// nil while iOS is asking for permission.
    @State private var cameraAllowed: Bool? = nil
    @State private var found = false
    /// A code was scanned that is not from an Olna server.
    @State private var isOther = false

    var body: some View {
        NavigationStack {
            Group {
                if cameraAllowed == true, DataScannerViewController.isSupported {
                    CodeScanner { text in
                        guard !found else { return }
                        guard let link = PairingLink(text: text) else {
                            isOther = true
                            return
                        }
                        found = true
                        onLink(link)
                    }
                    .overlay { Viewfinder(hint: isOther ? "That is not an Olna code.\nScan the one under Pair iPhone." : "Point at the code on your computer") }
                    .ignoresSafeArea(edges: .bottom)
                } else if cameraAllowed == nil {
                    ProgressView()
                } else {
                    unavailable
                }
            }
            .navigationTitle("Scan pairing code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: found)
        .task {
            cameraAllowed = await AVCaptureDevice.requestAccess(for: .video)
        }
    }

    /// There are two ways on, and both are a button.
    private var unavailable: some View {
        ContentUnavailableView {
            Label(cameraAllowed == false ? "Camera access is off" : "The camera is not available", systemImage: "camera")
        } description: {
            Text(cameraAllowed == false ? "Turn it on in Settings, or enter the code by hand." : "Enter the code by hand instead.")
        } actions: {
            VStack(spacing: 4) {
                Button("Enter the code by hand", action: onType)
                    .buttonStyle(Capsuled(isProminent: true))
                if cameraAllowed == false, let settings = URL(string: UIApplication.openSettingsURLString) {
                    Button("Open Settings") { openURL(settings) }
                        .buttonStyle(Quiet())
                }
            }
            .padding(.top, 12)
        }
    }
}

/// Where to hold the code. The rest of the picture steps back.
struct Viewfinder: View {
    let hint: String

    var body: some View {
        let window = RoundedRectangle(cornerRadius: 36, style: .continuous)
        ZStack {
            Color.black.opacity(0.45)
                .overlay { window.frame(width: 248, height: 248).blendMode(.destinationOut) }
                .compositingGroup()
            window
                .strokeBorder(.white, lineWidth: 3)
                .frame(width: 248, height: 248)
                .overlay(alignment: .bottom) {
                    Text(hint)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .frame(width: 280)
                        .contentTransition(.opacity)
                        .animation(.easeOut(duration: 0.2), value: hint)
                        .alignmentGuide(.bottom) { $0[.top] - 24 }
                }
        }
        // As one, so that the frame stays around the opening.
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onCode: onCode)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning {
            try? scanner.startScanning()
        }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onCode: (String) -> Void

        init(onCode: @escaping (String) -> Void) {
            self.onCode = onCode
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                if case .barcode(let barcode) = item, let text = barcode.payloadStringValue {
                    onCode(text)
                }
            }
        }
    }
}

// MARK: Type

private struct ManualSheet: View {
    let onLink: (PairingLink) -> Void

    private enum Field { case server, code }

    @FocusState private var focus: Field?
    @State private var server = ""
    @State private var code = ""

    private var link: PairingLink? {
        // A code has eight characters: until they are there, there is nothing to try.
        guard code.filter({ $0 != "-" }).count >= 8 else { return nil }
        return PairingLink(server: server, code: code)
    }

    var body: some View {
        SheetPage(title: "Enter the code") {
            Text("On your computer, open “Need help?” below the code. Both are there.")
            VStack(spacing: 12) {
                field("Server") {
                    TextField("Server", text: $server, prompt: Text(verbatim: "olna.example.com"))
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .submitLabel(.next)
                        .focused($focus, equals: .server)
                        .onSubmit { focus = .code }
                }
                field("Code") {
                    TextField("Code", text: $code, prompt: Text(verbatim: "ABCD-2345"))
                        .textInputAutocapitalization(.characters)
                        .font(.body.monospaced())
                        .submitLabel(.go)
                        .focused($focus, equals: .code)
                        .onSubmit(connect)
                        .onChange(of: code) { _, typed in code = Self.grouped(typed) }
                }
            }
            .autocorrectionDisabled()
        } bottom: {
            Button("Connect", action: connect)
                .buttonStyle(Capsuled(isProminent: true))
                .disabled(link == nil)
        }
        .onAppear { focus = .server }
    }

    private func field(_ name: String, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(name)
                .font(.footnote)
                .accessibilityHidden(true)
            input()
                .accessibilityLabel(name)
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .background(Color(uiColor: .secondarySystemFill), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    private func connect() {
        if let link { onLink(link) }
    }

    /// Written as the server shows it: "abcd2345" becomes "ABCD-2345".
    private static func grouped(_ typed: String) -> String {
        let clean = typed.uppercased().filter { $0.isLetter || $0.isNumber }
        return clean.count > 4 ? "\(clean.prefix(4))-\(clean.dropFirst(4))" : clean
    }
}
