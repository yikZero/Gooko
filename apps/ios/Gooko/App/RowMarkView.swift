import SwiftUI

/// The one mark of a row, before a task's title or at the end of any other: a dot for what asks for the person (`AlertTone`), a spinner for work under way. As
/// wide for each, so marks down a list stand in one column. Drawn only: its row says it in words (`accessibilityValue`).
struct RowMarkView: View {
    nonisolated static let width: CGFloat = 12

    let mark: RowMark

    var body: some View {
        ZStack {
            if let tone = mark.alert {
                AlertDot(tone: tone)
            } else if mark == .running {
                RunningSpinner()
            }
        }
        .frame(width: Self.width)
        .accessibilityHidden(true)
    }
}

/// Quiet gray spinner for work under way, small enough for the column of dots (the system's smallest is not). Drawn only:
/// the words beside it say the same.
struct RunningSpinner: View {
    nonisolated static let size: CGFloat = 11
    var onGlass = false

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.7)
            .stroke(
                onGlass ? AnyShapeStyle(.secondary) : AnyShapeStyle(.muted),
                style: StrokeStyle(lineWidth: 1.5, lineCap: .round)
            )
            .padding(0.75)
            .frame(width: Self.size, height: Self.size)
            .rotationEffect(.degrees(turning ? 360 : 0))
            .onAppear { turn(scenePhase == .active) }
            .onDisappear { turning = false }
            .onChange(of: scenePhase) { _, phase in turn(phase == .active) }
            .accessibilityHidden(true)
    }

    private func turn(_ active: Bool) {
        // Reduce Motion: it stands still.
        if active && !reduceMotion {
            withAnimation(.linear(duration: 1).repeatForever(autoreverses: false)) { turning = true }
        } else {
            withAnimation(.linear(duration: 0.1)) { turning = false }
        }
    }
}
