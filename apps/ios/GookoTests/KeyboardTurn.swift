import Testing

/// A test that has the keyboard come up. There is one for all windows, and the tests run side by side in one app: whoever
/// asks for it takes it from the one before. They go one at a time.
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

    private actor Line {
        static let shared = Line()
        private var isTaken = false
        private var waiting: [CheckedContinuation<Void, Never>] = []

        func enter() async {
            if isTaken { await withCheckedContinuation { waiting.append($0) } }
            isTaken = true
        }

        func leave() {
            if waiting.isEmpty { isTaken = false } else { waiting.removeFirst().resume() }
        }
    }
}

extension Trait where Self == KeyboardTurn {
    static var keyboard: Self { KeyboardTurn() }
}
