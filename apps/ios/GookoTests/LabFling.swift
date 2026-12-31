import ObjectiveC
import UIKit

/// A real fling of a scroll view: UIKit's own, with its deceleration and its callbacks, at the moments UIKit makes them.
/// Calling the delegate by hand would only say what the test's author thinks UIKit does: it is UIKit that ends a fling, and
/// says so, in the middle of a call that puts the list somewhere.
///
/// The scroll view's pan recognizer is told where the finger is; all that follows is UIKit's. On the display's time.
@MainActor
final class LabFling {
    private final class Finger {
        var state = UIGestureRecognizer.State.possible
        var moved = CGPoint.zero
        var speed = CGPoint.zero
    }

    private let list: UIScrollView
    private let finger = Finger()

    init(_ list: UIScrollView) {
        self.list = list
        let pan = list.panGestureRecognizer
        let finger = finger
        guard let own = object_getClass(pan),
            let puppet = objc_allocateClassPair(own, "LabPan-\(UUID().uuidString)", 0)
        else { return }
        let state: @convention(block) (AnyObject) -> Int = { _ in finger.state.rawValue }
        let moved: @convention(block) (AnyObject, UIView?) -> CGPoint = { _, _ in finger.moved }
        let speed: @convention(block) (AnyObject, UIView?) -> CGPoint = { _, _ in finger.speed }
        for (name, block) in [("state", state as Any), ("translationInView:", moved), ("velocityInView:", speed)] {
            let selector = NSSelectorFromString(name)
            let types = class_getInstanceMethod(own, selector).flatMap(method_getTypeEncoding)
            class_addMethod(puppet, selector, imp_implementationWithBlock(block), types)
        }
        objc_registerClassPair(puppet)
        object_setClass(pan, puppet)
    }

    /// The finger drags the list by `dy` (above 0: down the conversation), at `speed` points a second as it gets there,
    /// and stays on it.
    func drag(by dy: CGFloat, speed: CGFloat = 0) async {
        finger.speed = CGPoint(x: 0, y: -speed)
        pan(.began)
        for step in 1...4 {
            finger.moved.y = -CGFloat(step) * dy / 4
            pan(.changed)
            try? await Task.sleep(for: .milliseconds(16))
        }
    }

    /// Lets go of it. A list that was dragged with speed coasts when this returns.
    func letGo() {
        pan(.ended)
        finger.state = .possible
        finger.moved = .zero
    }

    private func pan(_ state: UIGestureRecognizer.State) {
        finger.state = state
        list.perform(NSSelectorFromString("handlePan:"), with: list.panGestureRecognizer)
    }
}
