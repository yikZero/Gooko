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

extension CAFrameRateRange {
    /// For what moves the messages. Left unsaid, an iPhone that shows 120 frames a second may give it 60.
    static let messages = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
}

/// The display's frames (`CADisplayLink`).
@MainActor
final class DisplayFrameClock: ChatFrameClock {
    /// How long a frame lasts.
    private var frame: CFTimeInterval = 1 / 60
    var now: CFTimeInterval { CACurrentMediaTime() }

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let link = link(tick)
        link.add(to: .main, forMode: .common)
        return { link.invalidate() }
    }

    func link(_ tick: @escaping (CFTimeInterval) -> Void) -> CADisplayLink {
        let proxy = DisplayLinkProxy { [weak self] link in
            self?.frame = link.targetTimestamp - link.timestamp
            tick(link.targetTimestamp)
        }
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.preferredFrameRateRange = .messages
        return link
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
        return { [weak self, weak runner] in
            // Over, and taken away.
            guard let runner, runner.superview != nil else { return 0 }
            let layer = runner.layer
            let hasBegun = layer.animationKeys()?.contains { (layer.animation(forKey: $0)?.beginTime ?? 0) > 0 }
            // Not on screen yet.
            guard hasBegun == true else { return 1 }
            // A frame ahead: what is set by it now is on screen with the next frame, when the keyboard is there.
            if let frame = self?.frame, layer.timeOffset != frame { layer.timeOffset = frame }
            return min(1, max(0, layer.presentation()?.frame.minX ?? 1))
        }
    }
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
