import Testing
import UIKit

@testable import Gooko

@Suite("The frames the messages move by")
@MainActor
struct ChatFrameClockTests {
    @Test("They ask for all the frames the screen has")
    func asksForAllFrames() {
        let link = DisplayFrameClock().link { _ in }
        defer { link.invalidate() }
        #expect(link.preferredFrameRateRange.preferred == 120)
        #expect(link.preferredFrameRateRange.minimum >= 80)
    }
}
