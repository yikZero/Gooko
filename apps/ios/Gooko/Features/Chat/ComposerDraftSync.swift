import SwiftUI

extension ComposerDraftStore {
    /// The text of a chat's composer: the draft itself, read and written where it is kept.
    func writing(_ key: String) -> Binding<String> {
        Binding(get: { self.written(for: key) }, set: { self.write($0, for: key) })
    }
}

extension Binding<String> {
    /// The text of a page that holds its own, and whose draft is `key`. What is written through it, by the keyboard, a paste
    /// or dictation, is in the draft at once. Not by an `onChange`: SwiftUI runs that only a few times before it draws again
    /// and leaves out the changes after, so the last words were on screen and not in the draft.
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
