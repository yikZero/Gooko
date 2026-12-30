import Foundation
import Observation

/// What the person does with a conversation's queued messages: sends one now, takes one out, clears them. One change at
/// a time. To be written anew a message is taken out first (`AppState.takeBack`): from then on it is only their draft.
@MainActor
@Observable
public final class ChatQueueEditor {
    /// The message that a change of is on its way, or `all`.
    public private(set) var busyItemId: String?
    public var noticeMessage: String?

    static let all = "__all__"

    public init() {}

    public func steerNow(_ item: QueuedMessage, appState: AppState, conversationId: String) async throws {
        guard item.sender == nil, busyItemId == nil else { return }
        busyItemId = item.id
        defer { busyItemId = nil }
        let res = try await appState.updateQueue(
            conversation: conversationId, .conversationsQueueSendNow, itemId: item.id)
        if res.alreadySent { noticeMessage = L10n.t("queue.notice.alreadySent") }
    }

    /// The message with its whole text, once it is out of the queue; nil when it is not: it was read by then, or another
    /// change is on its way. `giveBack`: the host keeps it until it is in a draft here.
    func deleteItem(
        _ item: QueuedMessage, giveBack: Bool, appState: AppState, conversationId: String
    ) async throws -> QueuedMessage? {
        guard item.sender == nil, busyItemId == nil else { return nil }
        busyItemId = item.id
        defer { busyItemId = nil }
        let res = try await appState.updateQueue(
            conversation: conversationId, .conversationsQueueDelete, itemId: item.id, giveBack: giveBack)
        guard res.alreadySent else { return res.removed?.first ?? item }
        noticeMessage = L10n.t("queue.notice.alreadySent")
        return nil
    }

    public func clearAll(appState: AppState, conversationId: String) async throws {
        guard busyItemId == nil else { return }
        busyItemId = Self.all
        defer { busyItemId = nil }
        // What the turn that goes on is to read is in the conversation, not in the dock that is cleared.
        _ = try await appState.updateQueue(conversation: conversationId, .conversationsQueueClear, keepSteer: true)
    }
}
