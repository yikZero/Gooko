import SwiftUI

public extension AppState {
    /// Changes a conversation's queued messages, by one of the `conversations.queue` methods.
    func updateQueue(
        conversation id: String,
        _ method: RpcMethod,
        itemId: String? = nil,
        keepSteer: Bool = false,
        giveBack: Bool = false
    ) async throws -> UpdateQueueResponse {
        var params: [String: JSONValue] = [
            "id": .string(id)
        ]
        if giveBack { params["giveBack"] = .bool(true) }
        if keepSteer { params["keepSteer"] = .bool(true) }
        if let itemId {
            params["itemId"] = .string(itemId)
        }
        return try await request(method: method, params: params)?.read(UpdateQueueResponse.self)
            ?? UpdateQueueResponse(ok: true, alreadySent: false, queue: [])
    }

    /// Messages no agent got go back into the conversation's draft, words and attachments, under what is there; every
    /// composer that shows it takes them over. The host lets go of those that fit. `shown`: the text of the composer on
    /// screen, which has them before the next key.
    internal func takeBack(_ items: [QueuedMessage], conversation id: String, shown: Binding<String>? = nil) {
        guard !items.isEmpty else { return }
        let taken = draftStore.putBack(items, for: id, maxFiles: uploadLimits.maxFiles)
        if let shown { shown.wrappedValue = draftStore.current(shown.wrappedValue, for: id) }
        dismissUnsent(taken.map(\.id), conversation: id)
    }
}
