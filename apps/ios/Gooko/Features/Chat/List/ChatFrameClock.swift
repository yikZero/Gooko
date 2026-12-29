import UIKit

/// Frames and time for the list's own animations: the display in the app, a clock the scroll lab steps in tests.
@MainActor
protocol ChatFrameClock: AnyObject {
    var now: CFTimeInterval { get }
    /// Calls `tick` with each frame's target time until the returned stop is called.
    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void
    /// Reads how much is still to come (1 to 0) of an animation UIKit starts in `view` now: the keyboard sliding away, with
    /// a curve of its own that is written down nowhere.
    func remaining(duration: TimeInterval, options: UIView.AnimationOptions, in view: UIView) -> () -> CGFloat
}

/// The display's frames (`CADisplayLink`).
@MainActor
final class DisplayFrameClock: ChatFrameClock {
    var now: CFTimeInterval { CACurrentMediaTime() }

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let proxy = DisplayLinkProxy(tick: tick)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.add(to: .main, forMode: .common)
        return { link.invalidate() }
    }

    func remaining(duration: TimeInterval, options: UIView.AnimationOptions, in view: UIView) -> () -> CGFloat {
        // Shows nothing: it goes from 1 to 0 beside what is animated, and where it is on screen says how far that is.
        let runner = UIView(frame: CGRect(x: 1, y: 0, width: 0, height: 0))
        view.addSubview(runner)
        UIView.animate(withDuration: duration, delay: 0, options: options) {
            runner.frame.origin.x = 0
        } completion: { _ in
            runner.removeFromSuperview()
        }
        return { [weak runner] in
            guard let runner else { return 0 }
            // Not on screen yet: it has not begun.
            return min(1, max(0, runner.layer.presentation()?.frame.minX ?? 1))
        }
    }
}

/// `CADisplayLink` retains its target: the proxy holds only the closure, whose owner holds it weakly.
@MainActor
private final class DisplayLinkProxy: NSObject {
    let tick: (CFTimeInterval) -> Void

    init(tick: @escaping (CFTimeInterval) -> Void) {
        self.tick = tick
    }

    @objc func step(_ link: CADisplayLink) { tick(link.targetTimestamp) }
}

/// How a list closes in on its bottom: a spring that starts and ends at rest and never swings past (Desktop `springStep`).
struct ChatGlideSpring {
    /// How fast it closes in, per second.
    private static let pull: CGFloat = 18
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
        // The bottom came closer while it moved: it stops there instead of going past and back.
        guard next * left > 0 else {
            speed = 0
            return 0
        }
        return next
    }

    /// Something else moved it for a frame: it goes on from that speed.
    mutating func moved(from left: CGFloat, to next: CGFloat, time: CFTimeInterval) {
        if time > 0 { speed = (next - left) / CGFloat(time) }
    }
}

/// Glides a scroll view to its bottom, wherever that is by now: a message landing, a reply starting or the keyboard going
/// down mid-way only moves the target. (A UIKit animated scroll aims at the bottom as it was when it started.)
///
/// It is the only thing that moves the list while it runs (docs/guardrails/scroll-and-chat-list.md, I14). An animation of
/// UIKit's beside it adds to it on screen, on a clock of its own: the two went past the bottom and back, the more the
/// later the main thread was. So it takes over one that runs (`start`), and goes down with the keyboard at the
/// keyboard's own pace (`keepPace`).
@MainActor
final class ChatBottomGlide {
    /// From further than one screen away nothing in between can be read: what is on screen fades into the end.
    private static let maxScreens: CGFloat = 1
    /// Core Animation keeps every `CATransition` under this key, whatever it is added for.
    static let fadeKey = kCATransition
    private static let fadeDuration: CFTimeInterval = 0.22
    /// What is left to glide as it fades in.
    private static let fadeRise: CGFloat = 24
    /// Stays at the bottom at least this long: a message being sent usually lands just after.
    private static let hold: CFTimeInterval = 0.15
    /// Lands after this long whatever still arrives (a reply streaming in keeps moving the bottom).
    private static let maxDuration: CFTimeInterval = 0.9

    private weak var scrollView: UIScrollView?
    private let clock: ChatFrameClock
    private let bottom: () -> CGFloat
    private let landed: () -> Void
    private var stopFrames: (() -> Void)?
    private var startedAt: CFTimeInterval = 0
    private var lastFrame: CFTimeInterval = 0
    private var spring = ChatGlideSpring()
    /// The keyboard's slide: what is still to come of it now, and at the last frame.
    private var pace: (remaining: () -> CGFloat, last: CGFloat)?

    var isRunning: Bool { stopFrames != nil }

    init(
        scrollView: UIScrollView, clock: ChatFrameClock, bottom: @escaping () -> CGFloat,
        landed: @escaping () -> Void
    ) {
        self.scrollView = scrollView
        self.clock = clock
        self.bottom = bottom
        self.landed = landed
    }

    isolated deinit {
        stopFrames?()
    }

    /// Starts gliding (also when already at the bottom, to hold it there for what lands next); a no-op while running.
    func start() {
        guard stopFrames == nil, let scrollView else { return }
        // Running before the offset moves below: a scroll callback it fires (a finger on the list) can stop it.
        startedAt = clock.now
        lastFrame = startedAt
        spring = ChatGlideSpring()
        // The part of the keyboard's slide that is over is done already. Most of it over, the list would have to go all the
        // way in the few frames left.
        if let pace {
            keepPace(with: pace.remaining)
            if pace.remaining() < 0.5 { self.pace = nil }
        }
        stopFrames = clock.frames { [weak self] now in self?.step(now) }
        // An animation of UIKit's that moves it (the keyboard, a search jump) ends here, where it is on screen now: read
        // first, for ending it puts the list where it was going. A fade goes on: it moves nothing.
        let movers = (scrollView.layer.animationKeys() ?? []).filter { $0 != Self.fadeKey }
        let shown = movers.isEmpty ? nil : scrollView.layer.presentation()?.bounds.origin.y
        scrollView.setContentOffset(scrollView.contentOffset, animated: false)
        for key in movers { scrollView.layer.removeAnimation(forKey: key) }
        if let shown { scrollView.contentOffset.y = shown }
        if bottom() - scrollView.contentOffset.y > scrollView.bounds.height * Self.maxScreens {
            Self.fade(scrollView)
            scrollView.contentOffset.y = bottom() - Self.fadeRise
        }
    }

    /// What the list shows after this update fades in over what it shows now. It moves nothing.
    static func fade(_ scrollView: UIScrollView) {
        let fade = CATransition()
        fade.type = .fade
        fade.duration = fadeDuration
        fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
        scrollView.layer.add(fade, forKey: fadeKey)
    }

    /// The keyboard or the composer slides now (`ChatFrameClock.remaining`): the list gets to its bottom along with it.
    func keepPace(with remaining: @escaping () -> CGFloat) {
        pace = (remaining, remaining())
    }

    /// Stops where it is (the reader took over).
    func stop() {
        stopFrames?()
        stopFrames = nil
    }

    /// Stops at the bottom.
    func land() {
        stop()
        scrollView?.contentOffset.y = bottom()
    }

    private func step(_ now: CFTimeInterval) {
        guard let scrollView else { return stop() }
        let left = bottom() - scrollView.contentOffset.y
        // A first frame that started before `start()` (the main thread running late) has a target time before it: no step
        // back the other way.
        let time = max(0, now - lastFrame)
        lastFrame = now
        if let next = paced(left) {
            spring.moved(from: left, to: next, time: time)
            scrollView.contentOffset.y += left - next
            return
        }
        if (abs(left) <= 0.5 && now - startedAt > Self.hold) || now - startedAt > Self.maxDuration {
            land()
            landed()
            return
        }
        guard abs(left) > 0.5 else { return }
        // At least a point a frame (Desktop `glideToBottom` too): a step under a pixel rounds away, so the last couple of
        // points would never close and the glide would run out its time, then snap.
        let moved = abs(left - spring.step(left, time: time))
        scrollView.contentOffset.y += min(abs(left), max(1, moved)) * (left < 0 ? -1 : 1)
    }

    /// What is left after this frame while the keyboard slides: the same share of it as the keyboard has.
    private func paced(_ left: CGFloat) -> CGFloat? {
        guard let pace else { return nil }
        let remaining = min(pace.last, pace.remaining())
        // The rest of it is less than a pixel, or the glide is done with it.
        guard remaining > 0.002, pace.last > 0 else {
            self.pace = nil
            return nil
        }
        self.pace = (pace.remaining, remaining)
        return left * remaining / pace.last
    }
}
