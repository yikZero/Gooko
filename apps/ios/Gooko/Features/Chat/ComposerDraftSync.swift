import SwiftUI

extension Binding<String> {
    /// The text of an input whose draft is `key`. What is written through it, by the keyboard, a paste or dictation, is in
    /// the draft at once. Not by an `onChange`: SwiftUI runs that only a few times before it draws again and leaves out the
    /// changes after, so the last words were on screen and not in the draft.
    @MainActor func typed(into store: ComposerDraftStore, for key: String) -> Binding<String> {
        let revision = store.textRevision(for: key)
        return Binding(
            get: { wrappedValue },
            set: {
                // A field that closes writes what it shows once more, maybe after that was sent.
                guard $0 != wrappedValue else { return }
                // The draft may have changed since this was drawn (a message in it did arrive): the key goes into what
                // it is now, or it would bring back what is gone.
                let text =
                    store.textRevision(for: key) == revision
                    ? $0
                    : PasteableComposerTextView.Coordinator.typed($0, over: wrappedValue, into: store.text(for: key))
                wrappedValue = text
                store.typedAt[key] = store.nowMs()
                store.setText(text, for: key)
            })
    }
}

/// Shows in a chat's composer what changes its draft other than by typing in it (`typed(into:for:)`): sent, put back,
/// shared, written on another device, an upload that is done.
private struct ComposerDraftSyncModifier: ViewModifier {
    let store: ComposerDraftStore
    let conversationId: String
    @Binding var text: String
    @Binding var stagedAttachments: [StagedAttachment]
    let isInputFocused: Bool

    /// What another device writes does not take the place of the words on screen then.
    private var isBeingTyped: Bool {
        isInputFocused && store.nowMs() - (store.typedAt[conversationId] ?? 0) < 1500
    }

    func body(content: Content) -> some View {
        content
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
                if isBeingTyped {
                    // The words stay on screen, and so in the draft: left now, they would be gone.
                    store.setText(text, for: conversationId)
                } else {
                    text = store.current(text, for: conversationId)
                }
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
