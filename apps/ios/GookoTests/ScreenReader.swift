import Testing
import UIKit

/// What VoiceOver would find on a page: how a test reaches a button or words of SwiftUI, which are no views.
///
/// SwiftUI tells of them only while accessibility is on in the simulator. It is off in a new one, as CI's is, and on for
/// good once a tool that drives apps was there (an XCUITest runner, Accessibility Inspector). So it is turned on here, and a test
/// looks through this, never through `accessibilityElements` itself: that finds nothing on one Mac and all on another.
@MainActor
struct ScreenReader {
    private let root: UIView

    init(_ root: UIView) throws {
        try #require(Self.isOn, "this iOS has no _AXSSetAutomationEnabled: find what turns accessibility on now")
        self.root = root
    }

    func first(where matches: (NSObject) -> Bool) -> NSObject? {
        func look(_ it: NSObject) -> NSObject? {
            if matches(it) { return it }
            let children =
                ((it as? UIView)?.subviews ?? []) + (it.accessibilityElements ?? []).compactMap { $0 as? NSObject }
            for child in children { if let found = look(child) { return found } }
            return nil
        }
        return look(root)
    }

    func says(_ words: String) -> Bool { first { $0.accessibilityLabel?.contains(words) == true } != nil }

    /// The button with these words, if it can be used.
    func button(_ words: String) -> NSObject? {
        first {
            $0.accessibilityLabel?.contains(words) == true && $0.accessibilityTraits.contains(.button)
                && !$0.accessibilityTraits.contains(.notEnabled)
        }
    }

    /// Presses the button with these words, once it can be used. Without one the test ends here.
    func press(_ words: String, sourceLocation: SourceLocation = #_sourceLocation) async throws {
        await waitUntil(sourceLocation: sourceLocation) { button(words) != nil }
        _ = try #require(button(words), sourceLocation: sourceLocation).accessibilityActivate()
    }

    /// The switch of XCUITest, which has no public name. It works at once, also for a page that is open already.
    private static let isOn: Bool = {
        typealias Switch = @convention(c) (Int32) -> Void
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
            let turn = dlsym(library, "_AXSSetAutomationEnabled")
        else { return false }
        unsafeBitCast(turn, to: Switch.self)(1)
        return true
    }()
}
