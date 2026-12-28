import Foundation

/// What the person does with a docked card or notice that is not an answer to the conversation.
extension AppState {
    /// The owner approved a `request_update` card: starts that update request (which also clears the card), as the
    /// desktop app does. Answers the way a sent answer does, so the card is guarded the same way meanwhile.
    func startServerUpdate(request: String) async -> CommandAckResult {
        do {
            _ = try await self.request(
                method: .serverUpdateStart, params: ["requestId": .string(request)])
            return .accepted
        } catch {
            return .failed(L10n.t("serverUpdate.notStarted", error.localizedDescription))
        }
    }

    /// Puts away a sign-in notice of an integration for this conversation ("Sign in later").
    func dismissMcpSignIn(conversation id: String, server: String) async throws {
        _ = try await request(
            method: .mcpLoginDismiss, params: ["conversationId": .string(id), "server": .string(server)])
    }
}
