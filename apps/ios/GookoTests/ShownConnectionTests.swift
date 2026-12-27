import Testing

@testable import Gooko

@MainActor
@Suite("What the app says of its connection")
struct ShownConnectionTests {
    /// Long enough that nothing shows by itself during a test.
    private static let long = Duration.seconds(600)

    /// Waits for what is to show; a busy machine may take a while.
    private func shows(_ status: ConnectionStatus, _ shown: ShownConnection) async -> Bool {
        for _ in 0..<500 where shown.status != status { try? await Task.sleep(for: .milliseconds(10)) }
        return shown.status == status
    }

    @Test("Opening the app says nothing of the dials that fail before the first connection")
    func launch() {
        let shown = ShownConnection(quiet: Self.long)
        shown.launched()
        for status in [ConnectionStatus.connecting, .offline, .connecting, .offline] {
            shown.follow(status)
            #expect(shown.status == .connected)
        }
        shown.follow(.connected)
        #expect(shown.status == .connected)
    }

    @Test("A connection that stays away is said to be connecting, not offline, before it is said to be offline")
    func lasting() async {
        let shown = ShownConnection(quiet: .zero, connecting: Self.long)
        shown.launched()
        shown.follow(.offline)
        #expect(await shows(.connecting, shown))
        shown.follow(.connecting)
        shown.follow(.offline)
        #expect(shown.status == .connecting)

        let impatient = ShownConnection(quiet: .zero, connecting: .zero)
        impatient.launched()
        impatient.follow(.offline)
        #expect(await shows(.offline, impatient))
        // Said once, it follows what happens: asked to try again, it tries.
        impatient.follow(.connecting)
        #expect(impatient.status == .connecting)
        impatient.follow(.connected)
        #expect(impatient.status == .connected)
    }

    @Test("What broke off while the app was away is not on screen when it comes back, and is said if it lasts")
    func away() async {
        let shown = ShownConnection(quiet: .milliseconds(20), connecting: .zero)
        shown.launched()
        shown.follow(.offline)
        #expect(await shows(.offline, shown))
        shown.left()
        #expect(shown.status == .connected)
        shown.follow(.connecting)
        shown.follow(.offline)
        // Longer than it would take on screen.
        try? await Task.sleep(for: .milliseconds(100))
        #expect(shown.status == .connected)
        shown.returned()
        #expect(shown.status == .connected)
        #expect(await shows(.offline, shown))
    }

    @Test("What only the person can mend shows at once, and pairing is connecting from the start")
    func atOnce() {
        let shown = ShownConnection(quiet: Self.long, connecting: Self.long)
        shown.launched()
        shown.follow(.offline)
        shown.follow(.revoked)
        #expect(shown.status == .revoked)
        shown.follow(.unpaired)
        #expect(shown.status == .unpaired)
        shown.follow(.connecting)
        #expect(shown.status == .connecting)
        shown.follow(.offline)
        #expect(shown.status == .connecting)
    }
}
