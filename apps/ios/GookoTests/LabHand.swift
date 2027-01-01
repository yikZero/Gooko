import ObjectiveC
import UIKit

/// A finger on a scroll view whose drags and flings are UIKit's own, on the test's time: the same moves end in the same
/// place every time. (`LabFling` flings on the display's time.)
///
/// The list's pan recognizer is told where the finger is, and UIKit's fling waits for `coast()` instead of the display.
@MainActor
final class LabHand {
    private(set) var isDown = false
    /// The fling came to its end, as the list says so and before the app hears of it.
    var onFlingEnd: () -> Void = {}

    private final class Finger {
        var state = UIGestureRecognizer.State.possible
        var moved = CGPoint.zero
        var speed = CGPoint.zero
        var isDown = false
    }

    private let list: UIScrollView
    private let finger = Finger()
    private var slid = false

    init(_ list: UIScrollView) {
        self.list = list
        let finger = finger
        let state: @convention(block) (AnyObject) -> Int = { _ in finger.state.rawValue }
        let moved: @convention(block) (AnyObject, UIView?) -> CGPoint = { _, _ in finger.moved }
        let speed: @convention(block) (AnyObject, UIView?) -> CGPoint = { _, _ in finger.speed }
        Self.puppet(
            list.panGestureRecognizer,
            [("state", state as Any), ("translationInView:", moved), ("velocityInView:", speed)])

        let tracking: @convention(block) (AnyObject) -> Bool = { _ in finger.isDown }
        let display: @convention(block) (AnyObject, AnyObject?) -> Void = { _, _ in }
        let ended = NSSelectorFromString("_scrollViewDidEndDeceleratingForDelegate")
        typealias Ended = @convention(c) (AnyObject, Selector) -> Void
        let tell = class_getMethodImplementation(object_getClass(list), ended).map { unsafeBitCast($0, to: Ended.self) }
        let end: @convention(block) (AnyObject) -> Void = { [weak self] list in
            MainActor.assumeIsolated { self?.onFlingEnd() }
            tell?(list, ended)
        }
        // What UIKit slides by itself, as when the content gets shorter under a list pulled past its end, goes by the
        // display too: here it is there at once, and ended a frame later (`coast`).
        let slide: @convention(block) (UIScrollView, CGPoint, Int, Bool, AnyObject?, AnyObject?) -> Void = {
            [weak self] list, to, _, _, _, _ in
            MainActor.assumeIsolated {
                self?.slid = true
                list.contentOffset = to
            }
        }
        let slides =
            "_animateScrollToContentOffset:animationCurve:animationAdjustsForContentOffsetDelta:animation:animationConfigurator:"
        Self.puppet(
            list,
            [
                ("isTracking", tracking as Any), ("_smoothScrollDisplayLink:", display), (slides, slide),
                ("_scrollViewDidEndDeceleratingForDelegate", end),
            ])
    }

    /// `object` answers these messages with the blocks from now on.
    private static func puppet(_ object: NSObject, _ blocks: [(name: String, block: Any)]) {
        guard let own = object_getClass(object),
            let puppet = objc_allocateClassPair(own, "Lab-\(UUID().uuidString)", 0)
        else { return }
        for (name, block) in blocks {
            let selector = NSSelectorFromString(name)
            let types = class_getInstanceMethod(own, selector).flatMap(method_getTypeEncoding)
            class_addMethod(puppet, selector, imp_implementationWithBlock(block), types)
        }
        objc_registerClassPair(puppet)
        object_setClass(object, puppet)
    }

    /// The finger comes down and drags the list by `dy` (above 0: down the conversation). It stays on it.
    func drag(by dy: CGFloat, speed: CGFloat = 0) {
        finger.isDown = true
        isDown = true
        // The touch stops a fling, or the way back from past an edge.
        if list.isDecelerating {
            let stop = NSSelectorFromString("_stopScrollDecelerationNotify:")
            typealias Stop = @convention(c) (AnyObject, Selector, Bool) -> Void
            if let run = class_getMethodImplementation(object_getClass(list), stop) {
                unsafeBitCast(run, to: Stop.self)(list, stop, true)
            }
        }
        finger.moved = .zero
        finger.speed = CGPoint(x: 0, y: -speed)
        pan(.began)
        guard dy != 0 else { return }
        for step in 1...4 {
            finger.moved.y = -CGFloat(step) * dy / 4
            pan(.changed)
            // Each comes in a frame of its own, which lays out what came on screen.
            list.layoutIfNeeded()
        }
    }

    /// It lets go: a list that was dragged with speed, or past its edge, goes on by itself (`coast`).
    func letGo() {
        guard isDown else { return }
        finger.isDown = false
        isDown = false
        pan(.ended)
        finger.state = .possible
        finger.moved = .zero
        holdTime()
    }

    /// One frame of the fling.
    func coast() {
        if slid {
            slid = false
            list.delegate?.scrollViewDidEndScrollingAnimation?(list)
        }
        guard list.isDecelerating else { return }
        // UIKit goes by the time since its last step: exactly a frame, whatever the clock says.
        let time = (list.value(forKey: "_lastUpdateTime") as? Double ?? 0) + LabClock.frame
        let step = NSSelectorFromString("_smoothScrollWithUpdateTime:")
        typealias Step = @convention(c) (AnyObject, Selector, Double) -> Void
        guard let run = class_getMethodImplementation(object_getClass(list), step) else { return }
        unsafeBitCast(run, to: Step.self)(list, step, time)
        holdTime()
    }

    /// A touch that stops a fling has UIKit catch up with the time first. To it none has gone by, however slow the machine.
    private func holdTime() {
        guard list.isDecelerating else { return }
        list.setValue(CACurrentMediaTime() + 60, forKey: "_lastUpdateTime")
    }

    private func pan(_ state: UIGestureRecognizer.State) {
        finger.state = state
        list.perform(NSSelectorFromString("handlePan:"), with: list.panGestureRecognizer)
    }
}

/// What UIKit refuses stops the app ("Invalid batch updates detected"). Here it is noted, so that a test can go on to
/// find the shortest way there.
@MainActor
enum LabRefusals {
    private final class Notes: @unchecked Sendable {
        var said: String?
        weak var list: AnyObject?
    }
    private static let notes = Notes()

    /// From now on it is noted of this list, and what was is forgotten. Of anything else it stops the app as ever: the
    /// tests of other suites run in between.
    static func note(_ list: UICollectionView) {
        notes.said = nil
        notes.list = list
        Thread.main.threadDictionary[NSAssertionHandlerKey] = handler
    }

    /// It stops the app again.
    static func stop() {
        Thread.main.threadDictionary.removeObject(forKey: NSAssertionHandlerKey)
    }

    static var said: String? { notes.said }

    private static let handler: NSAssertionHandler = {
        let handler = NSAssertionHandler()
        let selector = NSSelectorFromString("handleFailureInMethod:object:file:lineNumber:description:")
        guard let own = object_getClass(handler),
            let puppet = objc_allocateClassPair(own, "LabRefusals", 0),
            let types = class_getInstanceMethod(own, selector).flatMap(method_getTypeEncoding)
        else { return handler }
        let kept = notes
        let note: @convention(block) (AnyObject, Selector, AnyObject?, NSString?, Int, NSString?) -> Void = {
            _, method, object, _, _, text in
            guard let list = kept.list, object === list else {
                NSException(name: .internalInconsistencyException, reason: text as String?).raise()
                return
            }
            if kept.said == nil { kept.said = "\(NSStringFromSelector(method)): \(text ?? "")" }
        }
        class_addMethod(puppet, selector, imp_implementationWithBlock(note), types)
        objc_registerClassPair(puppet)
        object_setClass(handler, puppet)
        return handler
    }()
}
