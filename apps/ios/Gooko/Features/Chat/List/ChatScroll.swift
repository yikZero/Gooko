import UIKit

/// How the picture closes in on where the list is: a spring that starts and ends at rest and never swings past (Desktop
/// `glide.ts`).
struct ChatGlideSpring {
    /// How fast it closes in, per second.
    private static let pull: CGFloat = 18
    /// As UIKit's springs have it, without bounce: for what moves beside the list.
    static let duration: TimeInterval = 2 * .pi / pull
    /// A frame that took longer moves the list as one this long: after a commit that held the main thread, it does not leap.
    private static let longestFrame: CFTimeInterval = 0.034

    /// How fast what is left changes, points a second (below 0 as it closes in from above).
    private(set) var speed: CGFloat = 0

    /// What is left after a frame of `time`, of `left` before it.
    mutating func step(_ left: CGFloat, time: CFTimeInterval) -> CGFloat {
        let dt = CGFloat(min(max(time, 0), Self.longestFrame))
        let pulled = speed + Self.pull * left
        let fade = exp(-Self.pull * dt)
        let next = (left + pulled * dt) * fade
        speed = (speed - Self.pull * pulled * dt) * fade
        // It would go past and come back: it stops there.
        guard next * left > 0 else {
            speed = 0
            return 0
        }
        return next
    }

    /// With `left` left now, it is at most as fast as it can stop from.
    mutating func reaches(_ left: CGFloat) {
        speed = min(max(speed, min(0, -Self.pull * left)), max(0, -Self.pull * left))
    }
}

/// The one place that moves the chat list. Everything else says what it wants: the bottom, a row, that nothing on screen
/// moves. (Desktop: `chatScroll.ts`; docs/guardrails/scroll-and-chat-list.md, I14.)
///
/// The list belongs at `place` from the moment it is told to go there. A glide is only how its picture gets there: it
/// shows `left` short of the place, and that goes to nothing. So nobody asks whether the list is on its way: what
/// follows from where it is (is the reader at the bottom?) follows from `place`.
///
/// UIKit unmounts rows that are off the list's own bounds, also when an animation still shows them: the glide moves the
/// offset frame by frame.
///
/// The keyboard moves the composer by an animation of UIKit's, and the list by the same one, whatever else moves it then:
/// what shows is the sum. Nothing takes a slide over. To follow it frame by frame is to be late, also when the glide was
/// there first: the messages stood still for two frames, under the bars, and made up for it in one.
@MainActor
final class ChatScroll {
    /// What arrives this long after a glide began still glides in with it; then it is a reply streaming, followed as ever.
    private static let joins: CFTimeInterval = 0.9
    /// Tight, so a light drag up at once stops the list from following.
    private static let nearBottom: CGFloat = 24

    private struct Flight {
        var place: CGFloat
        /// How far the picture is short of the place (below 0: past it).
        var left: CGFloat
        var spring = ChatGlideSpring()
        let began: CFTimeInterval
        var lastFrame: CFTimeInterval
        /// The row it goes to; nil when it goes to the bottom.
        var row: String?
        /// Runs once the picture is there, or was stopped on its way.
        var ended: (() -> Void)?
        let stopFrames: () -> Void
    }

    private let list: UICollectionView
    private let layout: ChatListLayout
    private let clock: ChatFrameClock
    private var flight: Flight?
    /// When the last slide with the keyboard is over.
    private var slideEnd: CFTimeInterval?
    /// The picture is where the list is.
    var onArrived: () -> Void = {}
    /// It was put somewhere else at once: what shows there is on screen with the next frame.
    var onPut: () -> Void = {}

    init(list: UICollectionView, layout: ChatListLayout, clock: ChatFrameClock) {
        self.list = list
        self.layout = layout
        self.clock = clock
    }

    isolated deinit {
        flight?.stopFrames()
    }

    // MARK: Where it is

    /// Where the list belongs, and is but for a glide's picture.
    var place: CGFloat { flight?.place ?? list.contentOffset.y }
    var minY: CGFloat { -list.contentInset.top }
    var maxY: CGFloat { maxY(content: layout.collectionViewContentSize.height) }
    var isNearBottom: Bool { isNearBottom(place) }
    func isNearBottom(_ y: CGFloat) -> Bool { y >= maxY - Self.nearBottom }
    /// Where the list can be, nearest to `y`.
    func clamped(_ y: CGFloat) -> CGFloat { min(max(y, minY), maxY) }
    var isGliding: Bool { flight != nil }
    /// The row the list is gliding to.
    var rowAhead: String? { flight?.row }
    /// On its way to the bottom.
    var isGoingDown: Bool { flight != nil && rowAhead == nil }
    /// New content at the bottom glides in with a glide that only just began.
    var takesAlong: Bool { flight.map { clock.now - $0.began < Self.joins } ?? false }
    private var slides: Bool { slideEnd.map { clock.time(in: list) < $0 } ?? false }

    /// What shows of the list between the bars and the composer or the keyboard.
    private var visibleHeight: CGFloat {
        list.bounds.height - list.contentInset.top - list.contentInset.bottom
    }

    /// The end of the list with `content` in it.
    func maxY(content: CGFloat) -> CGFloat {
        max(minY, content + list.contentInset.bottom - list.bounds.height)
    }

    // MARK: Going somewhere

    func toBottom() {
        go(to: maxY, row: nil)
    }

    /// To `y`, for the row `row` to be read there. `ended` runs once the picture is there, or was stopped on its way.
    func go(to y: CGFloat, row: String?, ended: (() -> Void)? = nil) {
        let y = clamped(y)
        endScrolling()
        let before = flight?.ended
        flight?.ended = nil
        before?()
        if UIAccessibility.isReduceMotionEnabled || list.window == nil {
            stop()
        } else {
            // From further than what shows, nothing on screen now would still be there: no way to see.
            fly(to: y, from: list.contentOffset.y, row: row, within: visibleHeight)
        }
        guard let left = flight?.left else {
            list.contentOffset.y = y
            // The row it went to is there for `ended`.
            list.layoutIfNeeded()
            onPut()
            onArrived()
            ended?()
            return
        }
        flight?.ended = ended
        list.contentOffset.y = y - left
        guard left == 0 else { return }
        list.layoutIfNeeded()
        onPut()
    }

    /// The reader's finger moves it (a text selection dragged past the edge).
    func drag(to y: CGFloat) {
        list.contentOffset.y = y
    }

    /// The list is where it shows (the reader took over).
    func stop() {
        guard let flight else { return }
        self.flight = nil
        flight.stopFrames()
        flight.ended?()
    }

    /// The picture is where the list is, at once.
    func arrive() {
        guard let place = flight?.place else { return }
        // Before anyone hears that it ended, and with the glide over, so that no callback takes this for a step of it.
        let ended = flight?.ended
        flight?.ended = nil
        stop()
        list.contentOffset.y = place
        ended?()
        onArrived()
    }

    // MARK: Changes to the list

    /// Rows change (`rows`, with the layout's new heights already set), and the list belongs at `place` after it (nil:
    /// where it is). `shown`: that is the bottom, and the picture glides there from this offset. `reload`: `rows` reloads all of them.
    func change(to place: CGFloat?, from shown: CGFloat?, atBottom: Bool, reload: Bool, rows: () -> Void) {
        if let place {
            if let shown { fly(to: place, from: shown, row: nil) } else { flight?.place = place }
        }
        let y = place.map { $0 - (flight?.left ?? 0) }
        if reload {
            rows()
            if let y { list.contentOffset.y = y }
            list.layoutIfNeeded()
            return
        }
        // UIKit asks the layout where to put the offset while it inserts: there, so the cells on screen stay mounted and a
        // fling in progress keeps its momentum.
        layout.pendingTargetY = y ?? list.contentOffset.y
        rows()
        layout.pendingTargetY = nil
        if let y, abs(list.contentOffset.y - y) > 0.5 {
            if atBottom, flight == nil {
                // Also ends a scroll animation of UIKit's (the status bar tapped).
                list.setContentOffset(CGPoint(x: 0, y: y), animated: false)
            } else {
                // Through the bounds: a fling in progress keeps its momentum.
                list.bounds.origin.y = y
            }
        }
        list.layoutIfNeeded()
        // With a new content height UIKit takes a list that is past its end back to it at once. Going down with the
        // keyboard it is past the end, and the glide takes it back.
        if let y, flight != nil, abs(list.contentOffset.y - y) > 0.5 {
            list.bounds.origin.y = y
            list.layoutIfNeeded()
        }
    }

    /// The list's insets or its frame change (`resize`): a list that `sticks` keeps its bottom, else what is read stays
    /// clear of the bars and the keyboard. `bars`: so much of it is what came or went over the composer, which moves only
    /// who follows. `beside`: what else moves with it, in the same motion whatever the list does.
    func resize(
        sticks: Bool, bars: CGFloat, motion: ChatCoverMotion, _ resize: @escaping () -> Void,
        beside: @escaping () -> Void
    ) {
        let list = list
        let old = list.contentInset
        /// Keeps the passage read clear when the top bars change or the keyboard rises over the bottom, and gives the same
        /// distance back when it goes down: up and down again leaves the passage where it was.
        let placed = { [self] (from: CGFloat) -> CGFloat in
            if sticks { return maxY }
            let top = list.contentInset.top - old.top
            let bottom = list.contentInset.bottom - old.bottom - bars
            // Pulled past its top it is on its way back by itself.
            let highest = min(minY, from)
            return min(max(from - (abs(top) > 1 ? top : 0) + (abs(bottom) > 1 ? bottom : 0), highest), maxY)
        }
        // Before the insets change: with them UIKit takes a list that is past its new end back to it at once, part of the
        // way it is to move here.
        let from = place
        switch motion {
        case .slide(let duration, _):
            slideEnd = clock.time(in: list) + duration
            motion.animate { [self] in
                resize()
                if sticks || !list.isTracking { move(to: placed(from)) }
                beside()
            }
        case .glide where sticks && !slides, .atOnce where flight != nil, .glide where flight != nil:
            // It stays where it is on screen and glides on from there.
            let shown = list.contentOffset
            UIView.performWithoutAnimation {
                resize()
                list.contentOffset = shown
            }
            let next = placed(from)
            fly(to: next, from: shown.y, row: rowAhead)
            if flight == nil { list.contentOffset.y = next }
            motion.animate(beside)
        case .glide, .atOnce:
            let change = { [self] in
                resize()
                if sticks || !list.isTracking { move(to: placed(from)) }
            }
            // A bar, on top of the slide.
            if sticks, case .glide = motion { motion.animate(change) } else { change() }
            motion.animate(beside)
        }
    }

    /// The list belongs at `place` from now on, and the picture is as far from it as it was, but never over the top.
    private func move(to place: CGFloat) {
        let y = flight.map { max(place - $0.left, min(place, minY)) } ?? place
        flight?.place = place
        flight?.left = place - y
        if y != list.contentOffset.y { list.contentOffset.y = y }
    }

    // MARK: The glide

    /// The list belongs at `place`, and its picture glides there from `shown`. One that runs goes on at its speed. From
    /// further than `reach` (the list's height: what arrives at the end, a long message too, comes in from below) it is
    /// there at once.
    private func fly(to place: CGFloat, from shown: CGFloat, row: String?, within reach: CGFloat? = nil) {
        var left = place - shown
        let isFar = abs(left) > reach ?? list.bounds.height
        // Nothing is left to glide: it arrives with the next frame.
        if isFar { left = 0 }
        if let before = flight?.left {
            // Never away from the place, nor so fast that it would go past it and come back.
            if left * before < 0 { flight?.spring = ChatGlideSpring() } else { flight?.spring.reaches(left) }
            flight?.place = place
            flight?.left = left
            flight?.row = row
            return
        }
        guard abs(left) > 0.5 || isFar else { return }
        flight = Flight(
            place: place, left: left, began: clock.now, lastFrame: clock.now, row: row,
            stopFrames: clock.frames { [weak self] now in self?.step(now) })
    }

    /// A fling, or a scroll UIKit animates, ends here. The keyboard's slide does not.
    func endScrolling() {
        list.setContentOffset(list.contentOffset, animated: false)
    }

    private func step(_ now: CFTimeInterval) {
        guard var flight else { return }
        let left = flight.left
        // A first frame that started before the glide did (the main thread running late) has a target time before it: no
        // step back the other way.
        let time = max(0, now - flight.lastFrame)
        flight.lastFrame = now
        // At least a point a frame: a step under a pixel rounds away, and the last points would never close.
        let moved = min(abs(left), max(1, abs(left - flight.spring.step(left, time: time))))
        flight.left = left - (left < 0 ? -moved : moved)
        self.flight = flight
        // The reader's finger on the list stops the glide in the scroll callback of this.
        list.contentOffset.y = flight.place - flight.left
        if self.flight != nil, abs(flight.left) <= 0.5 { arrive() }
    }
}
