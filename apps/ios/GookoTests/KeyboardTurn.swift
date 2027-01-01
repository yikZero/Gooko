import Testing
import UIKit

/// A test that has the keyboard come up, or leaves a page in the key window. There is one keyboard for all windows, and the
/// tests run side by side in one app: whoever asks for it takes it from the one before, and a page that is left while it is
/// up takes it out at the side, where it stays when the window closes meanwhile. So these go one at a time, and each begins
/// with the keyboard away.
struct KeyboardTurn: TestTrait, SuiteTrait, TestScoping {
    var isRecursive: Bool { true }

    /// Each test has its turn, not the suite they are in.
    func scopeProvider(for test: Test, testCase: Test.Case?) -> Self? { testCase == nil ? nil : self }

    func provideScope(
        for _: Test, testCase _: Test.Case?, performing test: @Sendable () async throws -> Void
    ) async throws {
        await Line.shared.enter()
        do {
            try await test()
        } catch {
            await Line.shared.leave()
            throw error
        }
        await Line.shared.leave()
    }

    @MainActor
    private final class Line {
        static let shared = Line()
        private var isTaken = false
        private var waiting: [CheckedContinuation<Void, Never>] = []
        private var isUp = false

        private init() {
            let center = NotificationCenter.default
            for (name, isUp) in [
                (UIResponder.keyboardWillShowNotification, true), (UIResponder.keyboardDidHideNotification, false),
            ] {
                _ = center.addObserver(forName: name, object: nil, queue: nil) { _ in
                    MainActor.assumeIsolated { Line.shared.isUp = isUp }
                }
            }
        }

        func enter() async {
            if isTaken { await withCheckedContinuation { waiting.append($0) } }
            isTaken = true
        }

        func leave() async {
            let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            for window in windows { window.endEditing(true) }
            await waitUntil { !isUp }
            if waiting.isEmpty { isTaken = false } else { waiting.removeFirst().resume() }
        }
    }
}

extension Trait where Self == KeyboardTurn {
    static var keyboard: Self { KeyboardTurn() }
}
