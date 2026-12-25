import SwiftUI

/// The layout of both screens. The clover has the same place on each, so that pairing runs into
/// the first sync without anything jumping.
struct CloverPage<Top: View, Words: View, Bottom: View>: View {
    let fill: Double
    let isTurning: Bool
    var celebrations = 0
    /// The clover does what the main button does, which says it in words.
    let press: () -> Void
    @ViewBuilder let top: Top
    @ViewBuilder let words: Words
    @ViewBuilder let bottom: Bottom

    @Environment(\.dynamicTypeSize) private var textSize
    /// With the largest text the buttons would cover the words: they then come after them.
    private var isFlowing: Bool { textSize.isAccessibilitySize }

    var body: some View {
        GeometryReader { screen in
            // Measured from the top, over the height without the buttons: how many there are
            // makes no difference to the clover.
            let height = screen.size.height + screen.safeAreaInsets.bottom
            let size = min(208, height * 0.27)
            // It scrolls when large text makes it longer than the screen.
            ScrollView {
                VStack(spacing: 0) {
                    Button(action: press) {
                        Clover(size: size, fill: fill, isTurning: isTurning, celebrations: celebrations)
                            .contentShape(Circle())
                    }
                    .buttonStyle(CloverPress())
                    .accessibilityHidden(true)
                    .padding(.top, height * 0.14)
                    .padding(.bottom, size * 0.28)
                    words
                    if isFlowing { bottom.padding(.top, 40) }
                }
                .frame(maxWidth: 320)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack {
                Spacer()
                top
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 12)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !isFlowing {
                // Longer texts scroll away behind it.
                bottom
                    .frame(maxWidth: .infinity)
                    .padding(24)
                    .background(Color(uiColor: .systemBackground))
            }
        }
    }
}

/// A title and what goes with it. One text makes way for the next through a soft blur, so that
/// the two are never read together.
struct CloverWords: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(spacing: 8) {
            Text(title)
                .font(.title.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(detail)
                .foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
    }
}

extension AnyTransition {
    static func swap(reduceMotion: Bool) -> AnyTransition { reduceMotion ? .opacity : AnyTransition(.blurReplace) }
}

/// It gives under the finger at once, and springs back.
private struct CloverPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.95 : 1)
            .animation(configuration.isPressed ? .easeOut(duration: 0.12) : .spring(duration: 0.5, bounce: 0.4), value: configuration.isPressed)
    }
}

/// The button of the app: jet black when there is something to do, soft grey when there is not.
/// Wide enough for every text it shows on the main screen, so that it keeps its size there.
struct Capsuled: ButtonStyle {
    let isProminent: Bool
    @Environment(\.isEnabled) private var isEnabled

    /// A capsule, that does not cut into the text when large text takes more lines.
    private let shape = RoundedRectangle(cornerRadius: 28, style: .circular)

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .multilineTextAlignment(.center)
            // The accent is near white in dark mode, and the text on it black.
            .foregroundStyle(isProminent ? Color(uiColor: .systemBackground) : Color.primary)
            .padding(.horizontal, 24)
            .padding(.vertical, 8)
            .frame(minWidth: 168, minHeight: 50)
            .background(isProminent ? Color.accentColor : Color(uiColor: .secondarySystemBackground), in: shape)
            .contentShape(shape)
            .opacity(isEnabled ? 1 : 0.3)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.16), value: configuration.isPressed)
            .animation(.easeOut(duration: 0.16), value: isEnabled)
    }
}
