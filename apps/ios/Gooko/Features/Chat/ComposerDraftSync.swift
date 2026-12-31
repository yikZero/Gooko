import SwiftUI

/// Syncs a chat composer's local bindings with `ComposerDraftStore` (including live cross-device cloud updates
/// and background attachment upload completion without yanking the cursor while the user is actively typing).
private struct ComposerDraftSyncModifier: ViewModifier {
    let store: ComposerDraftStore
    let conversationId: String
    @Binding var text: String
    @Binding var stagedAttachments: [StagedAttachment]
    let isInputFocused: Bool
    @State private var lastLocalEditAt: Date = .distantPast

    func body(content: Content) -> some View {
        content
            .onChange(of: text) { _, newValue in
                if newValue != store.text(for: conversationId) { lastLocalEditAt = Date() }
                store.setText(newValue, for: conversationId)
            }
            // Attachments change in the store alone. Written back from here, those of a page that was not on screen
            // would come back after they were sent from another.
            .onChange(of: store.revision) { _, _ in
                let latestAttachments = store.attachments(for: conversationId)
                if stagedAttachments != latestAttachments {
                    stagedAttachments = latestAttachments
                }
            }
            .onChange(of: store.textRevision(for: conversationId)) { _, _ in
                text = store.current(text, for: conversationId)
            }
            .onChange(of: store.remoteRevision(for: conversationId)) { _, _ in
                if isInputFocused && Date().timeIntervalSince(lastLocalEditAt) < 1.5 { return }
                text = store.current(text, for: conversationId)
            }
    }
}

public extension View {
    func syncComposerDraft(
        store: ComposerDraftStore,
        conversationId: String,
        text: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        isInputFocused: Bool
    ) -> some View {
        modifier(
            ComposerDraftSyncModifier(
                store: store,
                conversationId: conversationId,
                text: text,
                stagedAttachments: stagedAttachments,
                isInputFocused: isInputFocused
            )
        )
    }
}
