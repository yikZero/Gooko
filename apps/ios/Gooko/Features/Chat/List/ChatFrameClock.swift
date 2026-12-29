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
