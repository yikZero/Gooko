import UIKit

/// Frames and time for the list's own animations: the display in the app, a clock the scroll lab steps in tests.
@MainActor
protocol ChatFrameClock: AnyObject {
    var now: CFTimeInterval { get }
    /// Calls `tick` with each frame's target time until the returned stop is called.
    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void
    /// The time an animation of UIKit's in `view` goes by.
    func time(in view: UIView) -> CFTimeInterval
}

extension CAFrameRateRange {
    /// For what moves the messages. Left unsaid, an iPhone that shows 120 frames a second may give it 60.
    static let messages = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
}

/// The display's frames (`CADisplayLink`).
@MainActor
final class DisplayFrameClock: ChatFrameClock {
    var now: CFTimeInterval { CACurrentMediaTime() }

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let link = link(tick)
        link.add(to: .main, forMode: .common)
        return { link.invalidate() }
    }

    func link(_ tick: @escaping (CFTimeInterval) -> Void) -> CADisplayLink {
        let proxy = DisplayLinkProxy { link in tick(link.targetTimestamp) }
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.preferredFrameRateRange = .messages
        return link
    }

    func time(in view: UIView) -> CFTimeInterval { view.layer.convertTime(CACurrentMediaTime(), from: nil) }
}

/// `CADisplayLink` retains its target: the proxy holds only the closure, whose owner holds it weakly.
@MainActor
private final class DisplayLinkProxy: NSObject {
    let tick: (CADisplayLink) -> Void

    init(tick: @escaping (CADisplayLink) -> Void) {
        self.tick = tick
    }

    @objc func step(_ link: CADisplayLink) { tick(link) }
}
