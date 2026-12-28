import SwiftUI

/// One line above the composer for an integration (MCP server) the conversation needs a sign-in for. The sign-in
/// itself runs in a browser on the Mac (its callback comes back to the host), so this line says where to do it and
/// can be put away, as "Sign in later" does on the desktop app.
struct ChatMcpSignInNotice: View {
    @Bindable var appState: AppState
    let conversationId: String
    let notice: McpSignInNotice

    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        ComposerNotice(
            systemImage: "key.fill",
            text: errorMessage ?? L10n.t(notice.resumes ? "mcp.signInOnMacResumes" : "mcp.signInOnMac", notice.server),
            closeLabel: L10n.t("mcp.signInLater"), isClosing: busy,
            onClose: { Task { await dismiss() } },
            actions: {}
        )
        .disabled(appState.connectionStatus != .connected)
    }

    private func dismiss() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.dismissMcpSignIn(conversation: conversationId, server: notice.server)
        } catch {
            errorMessage = error.textUnlessCancelled
        }
    }
}
