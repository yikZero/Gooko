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
                ? L10n.t("queue.afterCompaction") : L10n.t("queue.sending"),
            editingId: queueEditor.editingItem?.id,
            busyItemId: queueEditor.busyItemId,
            onSteerNow: { item in
                Task {
                    if let e = await queueEditor.steerNow(
                        item, appState: appState, conversationId: conversationId)
                    {
                        fail(e)
                    }
                }
                // It goes on in the conversation.
                scrollToBottomTick += 1
            },
            onEdit: { item in
                queueEditor.beginEdit(
                    item, appState: appState, conversationId: conversationId, draftText: $draftText,
                    stagedAttachments: $stagedAttachments, focus: $isInputFocused)
            },
            onCancelEdit: {
                queueEditor.cancelEdit(
                    appState: appState, conversationId: conversationId, draftText: $draftText,
                    stagedAttachments: $stagedAttachments)
            },
            onDelete: { item in Task { await delete(item) } },
            onClearAll: {
                Task {
                    if let e = await queueEditor.clearAll(
                        appState: appState, conversationId: conversationId, draftText: $draftText,
                        stagedAttachments: $stagedAttachments)
                    {
                        fail(e)
                    }
                }
            },
            onPreviewImages: {
                ChatImageViewerController.present($0, at: $1, appState: appState)
            }
        )
    }

    /// A message the model has not read goes back into the input, to be written anew.
    func rewrite(_ item: QueuedMessage) async {
        guard let taken = await delete(item, giveBack: true) else { return }
        // The input holds one of the dock's that is being edited: this one waits in the draft under it.
        guard queueEditor.editingItem == nil else {
            let kept = appState.draftStore.putBack([taken], for: conversationId)
            appState.dismissUnsent(kept.map(\.id), conversation: conversationId)
            return
        }
        takeBack([taken])
        isInputFocused = true
    }

    /// The message, out of the queue (`giveBack`: the host keeps it until it is in a draft here); nil when it is not: it was read by then, or the host did not hear.
    @discardableResult
    func delete(_ item: QueuedMessage, giveBack: Bool = false) async -> QueuedMessage? {
        do {
            return try await queueEditor.deleteItem(
                item, giveBack: giveBack, appState: appState, conversationId: conversationId, draftText: $draftText,
                stagedAttachments: $stagedAttachments)
        } catch {
            fail(error.localizedDescription)
            return nil
        }
    }

    /// Messages no agent got go back into the input.
    func takeBack(_ messages: [QueuedMessage]) {
        queueEditor.takeBack(
            messages, appState: appState, conversationId: conversationId,
            draftText: $draftText, stagedAttachments: $stagedAttachments)
    }
}
