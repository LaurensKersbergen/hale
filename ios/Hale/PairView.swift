import AVFoundation
import SwiftUI
import Vision
import VisionKit

struct PairView: View {
    @EnvironmentObject private var model: AppModel
    @State private var isScanning = false
    @State private var isTyping = false
    /// What was scanned or typed in a sheet that is closing.
    @State private var entered: PairingLink?

    var body: some View {
        VStack(spacing: 0) {
            Spacer()

            Mark(size: 72)
            Text("Olna")
                .font(.largeTitle.weight(.semibold))
                .padding(.top, 20)
            Text("Sends your Apple Health data to the Olna server you pair with: every kind you allow on the Health permission screen, with sleep, workouts, meals and, when you allow them, the cycle log and pregnancy. What you do not allow there stays on this iPhone.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 8)

            Spacer()

            if let problem = model.problem {
                Text(problem)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .padding(.bottom, 16)
            }

            Button {
                isScanning = true
            } label: {
                Group {
                    if model.isPairing {
                        ProgressView()
                    } else {
                        Label("Scan pairing code", systemImage: "qrcode.viewfinder")
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.isPairing)

            Button("Enter the code by hand") {
                isTyping = true
            }
            .font(.subheadline)
            .disabled(model.isPairing)
            .padding(.top, 16)

            Text("Open your Olna server in a browser and choose Pair iPhone to see the code.")
                .font(.footnote)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
                .padding(.top, 20)
            Text("The privacy statement of an Olna server is at its address, followed by /privacy.")
                .font(.footnote)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
                .padding(.top, 8)
        }
        .padding(24)
        .sheet(isPresented: $isScanning, onDismiss: pairWithEntered) {
            ScanSheet { link in
                entered = link
                isScanning = false
            }
        }
        .sheet(isPresented: $isTyping, onDismiss: pairWithEntered) {
            ManualSheet { link in
                entered = link
                isTyping = false
            }
        }
    }

    /// Pairing leads straight to the Health permission screen, and iOS cannot show that
    /// while a sheet is still closing. So pairing starts once the sheet is gone.
    private func pairWithEntered() {
        guard let link = entered else { return }
        entered = nil
        Task { await model.pair(link) }
    }
}

// MARK: Scan

private struct ScanSheet: View {
    let onLink: (PairingLink) -> Void

    @Environment(\.dismiss) private var dismiss
    /// nil while iOS is asking for permission.
    @State private var cameraAllowed: Bool? = nil
    @State private var found = false

    var body: some View {
        NavigationStack {
            Group {
                if cameraAllowed == true, DataScannerViewController.isSupported {
                    CodeScanner { text in
                        guard !found, let link = PairingLink(text: text) else { return }
                        found = true
                        onLink(link)
                    }
                    .ignoresSafeArea(edges: .bottom)
                } else if cameraAllowed == nil {
                    ProgressView()
                } else {
                    ContentUnavailableView(
                        "The camera is not available",
                        systemImage: "camera",
                        description: Text("Allow camera access for Olna in Settings, or enter the code by hand.")
                    )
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
        .task {
            cameraAllowed = await AVCaptureDevice.requestAccess(for: .video)
        }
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

    @Environment(\.dismiss) private var dismiss
    @State private var server = ""
    @State private var code = ""

    private var link: PairingLink? {
        PairingLink(server: server, code: code)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Server", text: $server, prompt: Text("olna.example.com"))
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Code", text: $code, prompt: Text("ABCD-2345"))
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                } footer: {
                    Text("Both are shown next to the pairing code on your server.")
                }
            }
            .navigationTitle("Enter the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") {
                        if let link { onLink(link) }
                    }
                    .disabled(link == nil)
                }
            }
        }
    }
}
