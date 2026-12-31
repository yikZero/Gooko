import SwiftUI

/// Puts what was shared to this chat from another app in its composer: the text after what is there, the files as if
/// picked. It waits for the connection, which an upload needs.
struct SharedContentReceiver: ViewModifier {
    let appState: AppState
    let conversationId: String
    /// The text of the composer on screen, which has what was shared before the next key.
    @Binding var text: String
    @Binding var isInputFocused: Bool
    let paused: Bool
    let attach: ([URL]) async -> Void

    private var isReady: Bool {
        !paused && appState.connectionStatus == .connected
            && appState.pendingShares.contains { $0.conversationId == conversationId }
    }

    func body(content: Content) -> some View {
        content.onChange(of: isReady, initial: true) { _, ready in
            guard ready else { return }
            let shares = appState.takeShares(for: conversationId)
            guard !shares.isEmpty else { return }
            let draft = appState.draftStore.text(for: conversationId)
            appState.draftStore.replaceText(
                ([draft] + shares.map(\.text)).filter { !$0.isEmpty }.joined(separator: "\n"), for: conversationId)
            text = appState.draftStore.current(text, for: conversationId)
            isInputFocused = true
            // All in one go: more than a message holds is then said once.
            Task {
                await attach(shares.flatMap(\.files))
                shares.forEach(ShareInbox.shared.remove)
            }
        }
    }
}
