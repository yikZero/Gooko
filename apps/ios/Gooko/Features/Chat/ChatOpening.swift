import SwiftUI

/// Covers a chat until its messages are on screen, not just loaded, then fades: they never pop in. The skeleton joins it
/// when that takes a while; sooner it would only flicker.
struct ChatOpeningCover: View {
    /// Ready this soon, it goes at once: from memory there is no fade under the push.
    private static let grace: Duration = .milliseconds(100)

    let isReady: Bool
    @State private var isOpen = false
    @State private var isSlow = false
    @State private var began = ContinuousClock.now

    var body: some View {
        ZStack {
            if !isOpen {
                Color(uiColor: ChatPalette.canvasBackground)
                    .ignoresSafeArea()
                    .overlay { if isSlow { ChatLoadingSkeletonView().transition(.opacity) } }
                    .transition(.opacity)
            }
        }
        .allowsHitTesting(false)
        .onChange(of: isReady, initial: true) {
            guard isReady, !isOpen else { return }
            withAnimation(ContinuousClock.now - began < Self.grace ? nil : .easeOut(duration: 0.18)) { isOpen = true }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(300))
            withAnimation(.easeOut(duration: 0.18)) { isSlow = true }
        }
    }
}
