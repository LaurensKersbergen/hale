import SwiftUI

/// The clover of the app icon without its plate, drawn after docs/olna-app-icons/olna-quarters-small.svg
/// so that its colours can move. They swirl while Olna syncs and come to rest where the icon has
/// them, and they rise like a liquid as the history arrives on the server.
struct Clover: View {
    let size: CGFloat
    /// How much of it has colour, 0 to 1.
    let fill: Double
    let isTurning: Bool
    /// Every change is a moment to celebrate.
    let celebrations: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var turn = Turn.rest

    /// Lengths in the drawing are for a clover this wide.
    private var unit: CGFloat { size / CloverShape.width }
    private var isDark: Bool { colorScheme == .dark }

    var body: some View {
        TimelineView(.animation(paused: turn == .rest)) { context in
            let angle = turn.angle(at: context.date)
            let speed = turn.speed(at: context.date)
            ZStack {
                glow(angle)
                CloverShape()
                    .fill(Color(red: 0.36, green: 0.17, blue: 0.29))
                    .blur(radius: 26 * unit)
                    .opacity(0.16)
                    .offset(y: 30 * unit)
                // What is not there yet: the same clover, empty.
                drawing(body: Color(white: isDark ? 0.24 : 1), light: isDark ? 0.12 : 1) {
                    Color(white: isDark ? 0.15 : 0.9)
                }
                drawing(body: .white, light: 1) {
                    swirl(angle, speed)
                        // Without motion nothing goes round: the colours are softer during a sync.
                        .opacity(reduceMotion && isTurning ? 0.6 : 1)
                }
                .mask(Liquid(level: fill, phase: angle).blur(radius: 2))
            }
            .frame(width: size, height: size)
            // It draws in a little each time the colours leave a lobe.
            .scaleEffect(1 - 0.0125 * (1 - cos(4 * angle * .pi / 180)))
        }
        .keyframeAnimator(initialValue: 0.0, trigger: celebrations) { [reduceMotion] view, pop in
            view.scaleEffect(reduceMotion ? 1 : 1 + 0.06 * pop)
        } keyframes: { _ in
            CubicKeyframe(1, duration: 0.18)
            SpringKeyframe(0, duration: 0.7, spring: .bouncy)
        }
        .animation(.smooth(duration: 0.8), value: fill)
        .animation(.easeOut(duration: 0.4), value: isTurning)
        .accessibilityHidden(true)
        .task(id: isTurning && !reduceMotion) {
            if isTurning, !reduceMotion {
                turn = turn.started(at: .now)
            } else if let settling = turn.settled(at: .now) {
                turn = settling.turn
                try? await Task.sleep(for: .seconds(settling.duration))
                if !Task.isCancelled { turn = .rest }
            }
        }
    }

    /// The light the colours throw below the clover. It flares up when there is something to celebrate.
    private func glow(_ angle: Double) -> some View {
        let spread = reduceMotion ? 0 : 0.18
        return colours(angle)
            .mask(CloverShape())
            .mask(Liquid(level: fill, phase: angle))
            .blur(radius: 60 * unit)
            .offset(y: 36 * unit)
            .keyframeAnimator(initialValue: 0.0, trigger: celebrations) { view, flare in
                view
                    .scaleEffect(1 + spread * flare)
                    .opacity(0.35 + 0.5 * flare)
            } keyframes: { _ in
                CubicKeyframe(1, duration: 0.25)
                CubicKeyframe(0, duration: 0.9)
            }
    }

    /// A rim, what is inside it, and the light on the edge.
    private func drawing(body: Color, light: Double, @ViewBuilder inside: () -> some View) -> some View {
        ZStack {
            CloverShape().fill(body)
            inside()
                .mask(CloverShape().scale(0.92).blur(radius: 16 * unit))
            Group {
                CloverShape()
                    .stroke(.white.opacity(0.95 * light), lineWidth: 22 * unit)
                    .blur(radius: 10 * unit)
                    .offset(y: 9 * unit)
                CloverShape()
                    .stroke(.white.opacity(0.9 * light), lineWidth: 7 * unit)
                    .blur(radius: 4 * unit)
            }
            .mask(CloverShape())
            CloverShape()
                .stroke(Color(red: 0.72, green: 0.52, blue: 0.62).opacity(0.7 * light), lineWidth: 2.5 * unit)
        }
    }

    /// The middle trails the edge, more so the faster it goes, like something stirred. At rest
    /// the rings line up and are the icon again.
    private func swirl(_ angle: Double, _ speed: Double) -> some View {
        ZStack {
            ForEach(0..<5) { ring in
                colours(angle - Double(ring) * speed * 0.13)
                    .mask {
                        if ring == 0 {
                            Rectangle()
                        } else {
                            let radius = size * (0.62 - 0.115 * CGFloat(ring))
                            RadialGradient(colors: [.black, .clear], center: .center, startRadius: radius * 0.55, endRadius: radius)
                        }
                    }
            }
            RadialGradient(colors: [Color(red: 1, green: 0.96, blue: 0.9).opacity(0.3), .clear], center: .center, startRadius: 0, endRadius: 200 * unit)
        }
    }

    private func colours(_ angle: Double) -> some View {
        CloverColours()
            // Wide enough to cover the lobes at every angle.
            .frame(width: size * CloverColours.reach, height: size * CloverColours.reach)
            .rotationEffect(.degrees(angle))
            .frame(width: size, height: size)
    }
}

/// Everything below a surface with a slow wave in it.
private struct Liquid: Shape {
    var level: Double
    /// In degrees. A whole turn brings the wave back to where it was.
    let phase: Double

    var animatableData: Double {
        get { level }
        set { level = newValue }
    }

    func path(in rect: CGRect) -> Path {
        // Out of sight below at 0 and above at 1.
        let surface = rect.maxY + rect.height * (0.05 - 1.1 * level)
        let phase = phase * .pi / 180
        var path = Path()
        path.move(to: CGPoint(x: rect.minX - 4, y: rect.maxY + rect.height * 0.2))
        for step in 0...32 {
            let part = Double(step) / 32
            let wave = 0.022 * sin(2 * .pi * part + 2 * phase) + 0.012 * sin(3 * .pi * part - 3 * phase)
            path.addLine(to: CGPoint(x: rect.minX - 4 + (rect.width + 8) * part, y: surface + rect.height * wave))
        }
        path.addLine(to: CGPoint(x: rect.maxX + 4, y: rect.maxY + rect.height * 0.2))
        path.closeSubpath()
        return path
    }
}

/// Where the colours are on their way round, in degrees. A sync ends whenever it ends: from there
/// they slow down to the end of the turn, without a jump, so even the shortest sync is one turn.
private enum Turn: Equatable {
    case rest
    case turning(from: Double, since: Date)
    case settling(from: Double, to: Double, speed: Double, since: Date, duration: Double)

    /// Degrees per second, and the seconds it takes to get there.
    private static let speed = 150.0
    private static let start = 0.3

    /// The colours linger in the lobes and hurry from one to the next.
    func angle(at date: Date) -> Double {
        let angle = progress(at: date)
        return angle - 0.6 * sin(4 * angle * .pi / 180) / 4 * 180 / .pi
    }

    func speed(at date: Date) -> Double {
        if self == .rest { return 0 }
        return (progress(at: date.addingTimeInterval(0.01)) - progress(at: date)) / 0.01
    }

    private func progress(at date: Date) -> Double {
        switch self {
        case .rest:
            return 0
        case .turning(let from, let since):
            let time = max(0, date.timeIntervalSince(since))
            return from + Turn.speed * (time - Turn.start * (1 - exp(-time / Turn.start)))
        case .settling(let from, let to, let speed, let since, let duration):
            // A curve that leaves at the speed it had and arrives at a standstill.
            let part = min(1, max(0, date.timeIntervalSince(since) / duration))
            let left = pow(1 - part, 2)
            return to - (to - from) * left * (1 + 2 * part) + speed * duration * part * left
        }
    }

    func started(at date: Date) -> Turn { .turning(from: progress(at: date), since: date) }

    func settled(at date: Date) -> (turn: Turn, duration: Double)? {
        guard case .turning(_, let since) = self else { return nil }
        let from = progress(at: date)
        let speed = Turn.speed * (1 - exp(-max(0, date.timeIntervalSince(since)) / Turn.start))
        // Too close to the end of this turn to slow down in time: take the next one.
        let to = ((from + 40) / 360).rounded(.up) * 360
        let duration = 0.5 + 0.9 * (to - from) / 360
        return (.settling(from: from, to: to, speed: speed, since: date, duration: duration), duration)
    }
}

/// Amber, ember, rose and violet, one for each lobe, running into each other in the middle.
private struct CloverColours: View {
    /// How much wider than the clover this is meant to be.
    static let reach: CGFloat = 1.3
    var body: some View {
        ZStack {
            row(Color(red: 1, green: 0.71, blue: 0.18), Color(red: 1, green: 0.353, blue: 0.122))
            row(Color(red: 0.925, green: 0.184, blue: 0.431), Color(red: 0.541, green: 0.263, blue: 0.871))
                .mask(LinearGradient(stops: stops(.clear, .black), startPoint: .top, endPoint: .bottom))
        }
    }

    private func row(_ left: Color, _ right: Color) -> LinearGradient {
        LinearGradient(stops: stops(left, right), startPoint: .leading, endPoint: .trailing)
    }

    private func stops(_ first: Color, _ second: Color) -> [Gradient.Stop] {
        let half = 140 / CloverShape.width / CloverColours.reach
        return [.init(color: first, location: 0.5 - half), .init(color: second, location: 0.5 + half)]
    }
}

/// Four circles of radius 192 on the diagonals, joined by curves of radius 36.
private struct CloverShape: Shape {
    static let width: CGFloat = 692.3

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for quarter in 0..<4 {
            let turn = CGAffineTransform(rotationAngle: CGFloat(quarter) * .pi / 2)
            // The lobe at the top right, then the hollow to the right of the middle.
            path.addArc(center: CGPoint(x: 154.15, y: -154.15), radius: 192, startAngle: .degrees(-132.54), endAngle: .degrees(42.54), clockwise: false, transform: turn)
            path.addArc(center: CGPoint(x: 322.15, y: 0), radius: 36, startAngle: .degrees(222.54), endAngle: .degrees(137.46), clockwise: true, transform: turn)
        }
        path.closeSubpath()
        let scale = min(rect.width, rect.height) / CloverShape.width
        return path.applying(CGAffineTransform(translationX: rect.midX, y: rect.midY).scaledBy(x: scale, y: scale))
    }
}
