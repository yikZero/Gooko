import Foundation

/// Where the reader is in the transcript, and so what a change to it must keep still. A value: the controller tells it
/// what the scroll view and the person did, and asks it before every update (`intent`).
///
/// ```text
/// following ──scrolls away──▶ reading ──scrolls back within 24 pt──▶ following
/// any ──bottom button, send──▶ following      (a finger on the way there: reading)
/// any ──search jump──▶ jumping(row) ──row on screen──▶ reading (following, when that is at the bottom)
/// ```
///
/// Only the person changes the mode. The list also moves without them, and near the bottom or not says nothing then:
/// content gets shorter, UIKit takes a list that is past its end back to it, a glide arrives, a fling is cut off because
/// the list was sent elsewhere.
struct ChatReader: Equatable {
    enum Mode: Equatable {
        /// At the bottom: what arrives keeps the bottom in view.
        case following
        /// Scrolled away: what they read stays where it is.
        case reading
        /// A search jump waiting for its row to be laid out.
        case jumping(String)
    }

    /// What an update keeps still.
    enum Intent: Equatable {
        /// The bottom (a following reader, nothing under a finger).
        case followBottom
        /// A row's top: the one given (a disclosure just tapped), else the first row the reader is reading.
        case hold(String?)
        /// Nothing yet: the reader is mid-scroll and the change is below them; it goes in when the scroll ends.
        case wait
    }

    private(set) var mode: Mode = .following
    /// A disclosure tapped: its row keeps its top where it is through the next update, whatever the mode.
    private(set) var heldRow: String?
    /// Then, a long message collapsed from its end: its top comes back on screen.
    private(set) var revealRow: String?
    /// A message has its menu open, or some of its text selected: nothing on screen moves by itself, not even at the
    /// bottom.
    private(set) var holding = false
    /// An update was put off until the scroll ends.
    private(set) var waiting = false
    /// The person moves the list: a drag, and the fling after it until it ends or the list is sent elsewhere.
    private var inHand = false
    /// The update going in is one where the person stands anew after: something they opened or closed, or their finger
    /// holding the list while it grows.
    private var settles = false

    /// The next commit has something to do for the reader, also with the same rows.
    var waitsForCommit: Bool { waiting || settles || heldRow != nil || revealRow != nil || jumpTarget != nil }

    /// Insets and new content keep the bottom in view.
    var sticksToBottom: Bool { mode == .following && !holding }
    var jumpTarget: String? {
        if case .jumping(let id) = mode { id } else { nil }
    }

    // MARK: Scroll view and person

    /// A finger begins to drag the list.
    mutating func dragBegan() {
        inHand = true
    }

    /// The finger moved the list (`byFinger`), or the fling after it did. A fling from before the list was sent
    /// elsewhere is not the reader taking over: a search jump stays pending.
    mutating func scrolled(nearBottom: Bool, byFinger: Bool = true) {
        if byFinger { inHand = true }
        guard inHand else { return }
        mode = nearBottom ? .following : .reading
    }

    /// The person's drag or fling ended. True when a put-off update should go in now.
    mutating func scrollEnded(nearBottom: Bool) -> Bool {
        if inHand { mode = nearBottom ? .following : .reading }
        inHand = false
        return takeWaiting()
    }

    /// The list came to rest by itself: a glide arrived, or a scroll of UIKit's ended. True when a put-off update should
    /// go in now.
    mutating func moveEnded() -> Bool {
        takeWaiting()
    }

    /// They stopped a glide on its way: they are where they see the list.
    mutating func tookOver(nearBottom: Bool) {
        if mode == .following, !nearBottom { mode = .reading }
    }

    /// The status bar tapped. `atBottom`: the top is the bottom too, in a short conversation.
    mutating func toTop(atBottom: Bool) {
        mode = atBottom ? .following : .reading
        inHand = false
    }

    /// The bottom button, or a message sent: following, whatever came before. True when a put-off update should go in
    /// now.
    mutating func toBottom() -> Bool {
        mode = .following
        holding = false
        inHand = false
        return takeWaiting()
    }

    mutating func jump(to id: String) {
        mode = .jumping(id)
        inHand = false
    }

    /// The list goes to a row for them: a jump's, or the top of a long message they closed. True when a put-off update
    /// should go in now.
    mutating func landed(atBottom: Bool) -> Bool {
        mode = atBottom ? .following : .reading
        inHand = false
        return takeWaiting()
    }

    mutating func toggled(row: String, revealTop: Bool) {
        heldRow = row
        if revealTop { revealRow = row }
    }

    mutating func holdBegan() {
        holding = true
    }

    /// The menu was closed (`resume`: a follower goes on to the bottom) or the selection ended, which leaves the reader
    /// where they are. True when the list has to catch up with the bottom.
    mutating func holdEnded(nearBottom: Bool, resume: Bool) -> Bool {
        holding = false
        guard mode == .following, !nearBottom else { return false }
        if !resume { mode = .reading }
        return resume
    }

    // MARK: Updates

    /// What the next update keeps still. `topOnly`: the change is only above the reader (an older page); `fingerDown`:
    /// a finger is on the list; `moving`: a drag or a fling is moving it.
    mutating func intent(topOnly: Bool, fingerDown: Bool, moving: Bool) -> Intent {
        settles = heldRow != nil || (mode == .following && fingerDown)
        if let row = heldRow {
            heldRow = nil
            return .hold(row)
        }
        switch mode {
        case .following where !fingerDown && !holding:
            return .followBottom
        case .reading where moving && !topOnly:
            waiting = true
            return .wait
        default:
            return .hold(nil)
        }
    }

    /// Whether an update for what changed in the rows would only wait (`intent`): it need not be made before the scroll
    /// ends, and is asked for then.
    mutating func putsOff(moving: Bool) -> Bool {
        guard mode == .reading, moving, heldRow == nil else { return false }
        waiting = true
        return true
    }

    /// After an update that held a row. Only one of the person's own (`settles`) says where they are now; content that
    /// changed by itself does not, however near it brought the bottom.
    mutating func held(nearBottom: Bool) {
        defer { settles = false }
        guard settles, !holding else { return }
        if mode == .following || mode == .reading { mode = nearBottom ? .following : .reading }
    }

    /// The update went in: no longer waiting. Returns the row whose top to bring back, if any.
    mutating func committed() -> String? {
        waiting = false
        defer { revealRow = nil }
        return revealRow
    }

    private mutating func takeWaiting() -> Bool {
        defer { waiting = false }
        return waiting
    }
}
