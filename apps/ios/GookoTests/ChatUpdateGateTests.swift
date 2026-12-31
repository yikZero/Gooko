import Testing
@testable import Gooko

@MainActor
@Suite("One update of the chat list at a time")
struct ChatUpdateGateTests {
    @Test("Asked for during an update: one more follows, however often it was asked for, and then none")
    func askedMeanwhile() {
        let gate = ChatUpdateGate()
        var next = 0
        #expect(gate.begin())
        #expect(!gate.begin() && !gate.begin())
        gate.end {
            next += 1
            #expect(gate.begin())
        }
        #expect(next == 1 && gate.isUpdating)
        gate.end { next += 1 }
        #expect(next == 1 && !gate.isUpdating)
    }
}
