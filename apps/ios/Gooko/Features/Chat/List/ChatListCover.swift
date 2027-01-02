import SwiftUI
import UIKit

/// What covers the list, which runs full screen under it. The list moves with each part in its own way, so it is told
/// what changed: by how much says nothing about that (the bar of a command is lower than two lines of text).
struct ChatListCover: Equatable {
    /// The bars at the top.
    var top: CGFloat = 0
    /// Everything at the bottom: the app's bar, the composer, what stands over it, the keyboard.
    var bottom: CGFloat = 0
    /// Of `bottom`, what is under the composer: the keyboard, or the app's bar.
    var keyboard: CGFloat = 0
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

    /// The keyboard is what moves it, so it goes by the keyboard's curve, however long ago that was told.
    func isTaken(from before: ChatListCover) -> Bool { abs(keyboard - before.keyboard) > 0.5 }

    @MainActor func move(from before: ChatListCover) -> Move {
        let composer = bottom - bars - written - (before.bottom - before.bars - before.written)
        // A key adds or takes one line, whatever size the text has.
        let lines = abs(written - before.written) / PasteableUITextView.composerFont().lineHeight
        if abs(composer) > 0.5 || lines > 1.5 { return .slide }
        return abs(bars - before.bars) > 0.5 ? .glide : .atOnce
    }
}

/// How all that goes with the cover takes one change of it: the list, and the ground under the composer, which hides what of
/// the list is still to come or has yet to go. Worked out once for both (`ChatHistoryController.motion`): the ground had
/// a rule of its own, and was there before the messages and the composer were.
enum ChatCoverMotion {
    case atOnce
    /// In step with the list's own glide.
    case glide
    case slide(duration: TimeInterval, options: UIView.AnimationOptions)

    @MainActor func animate(_ change: @escaping () -> Void) {
        switch self {
        case .atOnce: change()
        case .glide:
            UIView.animate(springDuration: ChatGlideSpring.duration, options: .allowUserInteraction, animations: change)
        case .slide(let duration, let options):
            UIView.animate(withDuration: duration, delay: 0, options: options, animations: change)
        }
    }
}

/// The heights in the area under the messages (`chatDock`), measured where each is laid out.
struct ChatDockHeights: Equatable {
    /// Between two bars, and between them and the composer.
    static let spacing: CGFloat = 8
    /// Over all of it.
    static let top: CGFloat = 10

    /// Of the page over the keyboard, from the bar at its top.
    var page: CGFloat = .infinity
    /// Where it ends on the screen: at the keyboard, or over the app's bar.
    var bottom: CGFloat = 0
    /// The composer alone.
    var composer: CGFloat = 0
    /// What is there to stand over it, with the space between.
    var bars: CGFloat = 0
    /// It fits, after the card of what waits has given way: behind the bar at the top of the page is no place for it.
    var showsBars: Bool { bars <= page - composer }
    /// What does stand over the composer.
    var over: CGFloat { showsBars ? bars : 0 }
    var written: CGFloat = 0
    /// All of it.
    var dock: CGFloat { Self.top + over + composer }
}

extension View {
    func onHeight(_ action: @escaping (CGFloat) -> Void) -> some View {
        onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: action)
    }
}
