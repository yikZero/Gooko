import SwiftUI
import UIKit

/// A task or an assistant a `gooko://` link names. The link may come from anywhere, so the server is asked first whether
/// this person has it.
extension AppState {
    /// Goes to the linked conversation, or says that it is not there (`true`). Waits for a connection to ask on.
    func followLinkedConversation() async -> Bool {
        guard let id = linkedConversationId, pairing != nil else { return false }
        if !conversations.contains(where: { $0.id == id }) {
            guard connectionStatus == .connected else { return false }
            do {
                _ = try await request(
                    method: .conversationsHistoryGetAround,
                    params: ["id": .string(id), "seq": .number(0), "before": .number(0), "after": .number(1)],
                    timeout: .seconds(10))
            } catch TransportError.requestFailed(_, code: "not_found") {
                if linkedConversationId == id { linkedConversationId = nil }
                return true
            } catch {
                // The server did not say: the chat opens, and shows what is wrong.
            }
            guard !Task.isCancelled, linkedConversationId == id else { return false }
        }
        linkedConversationId = nil
        pendingDeepLinkConversationId = id
        return false
    }

    fileprivate struct LinkAsk: Equatable {
        let id: String?
        let paired: Bool
        let connected: Bool
    }

    fileprivate var linkAsk: LinkAsk {
        LinkAsk(id: linkedConversationId, paired: pairing != nil, connected: connectionStatus == .connected)
    }
}

extension View {
    func followsLinkedConversation(_ appState: AppState) -> some View {
        task(id: appState.linkAsk) {
            guard await appState.followLinkedConversation() else { return }
            UIViewController.notice(L10n.t("link.notFound"))
        }
    }
}
