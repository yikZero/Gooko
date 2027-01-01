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

    /// How the messages go along with a change at the bottom, however low what came or went is.
    enum Move {
        /// A line more or less of what is being written is there with the key that wrote it.
        case atOnce
        /// A bar alone: the list's own glide, which takes along what arrives with it (the step that started the command).
        case glide
        /// The keyboard, the composer, or many lines pasted or cleared: on the system's curve.
        case slide
    }

    @MainActor func move(from before: ChatListCover) -> Move {
        let composer = bottom - bars - written - (before.bottom - before.bars - before.written)
        // A key adds or takes one line, whatever size the text has.
        let lines = abs(written - before.written) / PasteableUITextView.composerFont().lineHeight
        if abs(composer) > 0.5 || lines > 1.5 { return .slide }
        return abs(bars - before.bars) > 0.5 ? .glide : .atOnce
    }
}

/// The heights in the area under the messages (`chatDock`), measured where each is laid out.
struct ChatDockHeights: Equatable {
    /// Between two bars, and between them and the composer.
    static let spacing: CGFloat = 6
    /// Over all of it.
    private static let top: CGFloat = 10

    /// Where it ends on the screen: at the keyboard, or over the app's bar.
    var bottom: CGFloat = 0
    /// The composer alone.
    var composer: CGFloat = 0
    /// What stands over it, with the space between.
    var bars: CGFloat = 0
    var written: CGFloat = 0
    /// All of it.
    var dock: CGFloat { Self.top + bars + composer }
}

extension View {
    func onHeight(_ action: @escaping (CGFloat) -> Void) -> some View {
        onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: action)
    }
}
