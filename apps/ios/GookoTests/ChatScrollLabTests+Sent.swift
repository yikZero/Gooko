import Testing
import UIKit
@testable import Gooko

extension ChatScrollLabTests {
    /// Where the message comes in is open to see in a conversation that fits on the screen; in a longer one the composer is
    /// over it.
    @Test("A message sent fades in from nothing, in no frame is it there before", arguments: [true, false])
    func sentFadesInFromNothing(fits: Bool) async throws {
        let history = fits ? Array(fixture.history.prefix(1)) : fixture.history
        let lab = try ChatLab("sent-\(fits)", history: history)
        defer { lab.close() }
        await lab.pass(800)
        #expect((lab.maxY <= 0) == fits)
        lab.holdUIKitTime()
        lab.record()
        lab.send(fixture.next)
        await lab.pass(500)
        lab.stopRecording()
        #expect(lab.beganFading[fixture.next.user.id] == true, "the first frame with it shows it in full")
        let shown = lab.frames.compactMap { $0.opacity[fixture.next.user.id]?.shown }
        #expect((shown.first ?? 1) < 0.05, "it begins at \(shown.first ?? 1)")
        #expect(shown.last == 1, "it is there in the end: \(shown.last ?? 0)")
        lab.expectCleanFrames("sent")
    }
}
