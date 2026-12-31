import SwiftUI

/// What covers the list, which runs full screen under it. The list moves with each part in its own way, so it is told
/// what changed: by how much says nothing about that (the bar of a command is lower than two lines of text).
struct ChatListCover: Equatable {
    /// The bars at the top.
    var top: CGFloat = 0
    /// Everything at the bottom: the app's bar, the composer, what stands over it, the keyboard.
    var bottom: CGFloat = 0
    /// Of `bottom`, what stands over the composer: a command that runs, the queue, a card. It comes and goes by itself.
    var bars: CGFloat = 0
    /// Of `bottom`, the text being written.
    var written: CGFloat = 0

    /// Whether the messages slide along: with all that comes and goes at the bottom, however low it is. A line more or less
    /// of what is being written is there with the key that wrote it.
    func slides(from before: ChatListCover) -> Bool {
        abs(bottom - written - before.bottom + before.written) > 0.5
    }
}

/// The heights in the area under the messages, measured where each is laid out.
struct ChatDockHeights: Equatable {
    /// All of it: the bars and the composer.
    var dock: CGFloat = 0
    /// The composer alone.
    var composer: CGFloat = 0
    var written: CGFloat = 0
}

extension View {
    func onHeight(_ action: @escaping (CGFloat) -> Void) -> some View {
        onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: action)
    }
}
