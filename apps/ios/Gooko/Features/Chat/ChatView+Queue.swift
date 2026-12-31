import SwiftUI

// What the person does with messages that the model has not read: those that wait in the dock for the turn to end, and
// those at the tail of the conversation for the turn that goes on.

extension ChatView {
    var queueDock: some View {
        ChatQueueDockView(
            appState: appState,
            queue: viewModel.followUps,
            waiting: viewModel.queueing,
            waitingLabel: viewModel.state.isCompacting
                ? L10n.t("queue.afterCompaction")
                : L10n.t(viewModel.state.isQueued ? "tasks.state.queued" : "queue.sending"),
            busyItemId: queueEditor.busyItemId,
            onSteerNow: { item in
                Task {
                    await orFail {
                        try await queueEditor.steerNow(item, appState: appState, conversationId: conversationId)
                    }
                }
                // It goes on in the conversation.
                scrollToBottomTick += 1
            },
            onEdit: { item in Task { await rewrite(item) } },
            onDelete: { item in Task { await delete(item) } },
            onClearAll: {
                Task {
                    await orFail { try await queueEditor.clearAll(appState: appState, conversationId: conversationId) }
                }
            },
            onPreviewImages: {
                ChatImageViewerController.present($0, at: $1, appState: appState)
            }
        )
    }

    /// A message the model has not read goes back into the input, to be written anew. Taken out of the queue first: the
    /// model could read it in the middle of that.
    func rewrite(_ item: QueuedMessage) async {
        let maxFiles = appState.uploadLimits.maxFiles
        guard appState.draftStore.hasRoom(for: item, in: conversationId, maxFiles: maxFiles) else {
            attachNotice = L10n.t("composer.attachLimit", maxFiles)
            errorHapticTick += 1
            return
        }
        guard let taken = await delete(item, giveBack: true) else { return }
        takeBack([taken])
        if isOnScreen { isInputFocused = true }
    }

    /// Messages no agent got go back into the input.
    func takeBack(_ messages: [QueuedMessage]) {
        // Off screen, what this page shows may be older than the draft.
        appState.takeBack(messages, conversation: conversationId, shown: isOnScreen ? $draftText : nil)
    }

    /// The message, out of the queue; nil when it is not: it was read by then, or the host did not hear.
    @discardableResult
    func delete(_ item: QueuedMessage, giveBack: Bool = false) async -> QueuedMessage? {
        await orFail {
            try await queueEditor.deleteItem(
                item, giveBack: giveBack, appState: appState, conversationId: conversationId)
        } ?? nil
    }

    /// A change of the queue; why it could not be made is said.
    @discardableResult
    private func orFail<T>(_ change: @MainActor () async throws -> T) async -> T? {
        do {
            return try await change()
        } catch {
            if let text = error.textUnlessCancelled { fail(text) }
            return nil
        }
    }
}
