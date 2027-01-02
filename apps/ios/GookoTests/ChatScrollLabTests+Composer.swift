import Foundation
import Testing
import UIKit

@testable import Gooko

// What comes and goes around the messages, in the scroll lab: a bar over the composer, a line being written, the message
// that was just sent.

extension ChatScrollLabTests {
    // A command that ends takes 36 pt away: less than what the list once took for a line being written, so all messages
    // fell by that in one frame.
    @Test(
        "A bar over the composer comes and goes, however low it is: at the bottom the messages move along, frame by frame",
        arguments: [CGFloat(16), 36, 60])
    func barComesAndGoes(height: CGFloat) async throws {
        let lab = try ChatLab("bar-\(height)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.record()
        lab.nextFrame()
        // From the end of the messages to the ground under the composer.
        let gap = lab.frames[0].ground + lab.frames[0].offset
        for bar in [height, 0] {
            let from = lab.cv.contentOffset.y
            lab.record()
            lab.nextFrame()
            lab.setBar(bar)
            await lab.pass(400)
            lab.stopRecording()
            let what = bar > 0 ? "a bar comes" : "a bar goes"
            let steps = zip(lab.frames, lab.frames.dropFirst()).map { abs($1.offset - $0.offset) }
            #expect((steps.max() ?? 0) <= height / 4, "\(what): moves by \(steps.max() ?? 0) of \(height)pt in a frame")
            let end = try #require(lab.frames.last?.offset)
            #expect(abs(abs(end - from) - height) <= ChatLab.pixel, "\(what): \(from) → \(end)")
            #expect(abs(end - lab.maxY) <= ChatLab.pixel, "\(what): at the bottom")
            let cut = lab.frames.map { gap - $0.ground - $0.offset }.max() ?? 0
            #expect(cut <= 2, "\(what): the ground under the composer covers \(cut)pt of the last line")
            lab.expectOneWayDown(what)
            lab.expectCleanFrames(what)
        }
    }

    // It was where it would end in the first frame, and what was still to go showed under the composer on its way.
    @Test(
        "The keyboard goes and comes, and what was written is cleared: the ground under the composer goes along, also over a page read further up",
        arguments: [false, true])
    func groundGoesAlong(reading: Bool) async throws {
        let lab = try ChatLab("ground-\(reading)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.setBottomInset(390)
        await lab.pass(400)
        if reading { await lab.scroll(by: -1500) }
        let changes: [(String, CGFloat, @MainActor () -> Void)] = [
            ("the keyboard goes", 300, { lab.setBottomInset(90) }), ("it comes", 300, { lab.setBottomInset(390) }),
            ("many lines", 88, { lab.setWritten(88) }), ("they are cleared", 88, { lab.setWritten(0) }),
        ]
        for (what, height, change) in changes {
            lab.record()
            lab.nextFrame()
            change()
            await lab.pass(400)
            lab.stopRecording()
            let ground = lab.frames.map(\.ground)
            let most = zip(ground, ground.dropFirst()).map { abs($1 - $0) }.max() ?? 0
            #expect(most <= height / 4, "\(what): the ground moves by \(most) of \(height)pt in a frame")
            #expect(abs(abs(ground[0] - (ground.last ?? 0)) - height) <= ChatLab.pixel, "\(what): it gets there")
            // As the messages do: the same distance between them in every frame.
            let apart = lab.frames.map { $0.ground + $0.offset }
            let off = apart.map { abs($0 - apart[0]) }.max() ?? 0
            #expect(off <= 1, "\(what): \(off)pt between the ground and the messages")
        }
    }

    @Test("Sent with the keyboard up: the ground goes down with the composer, not before it")
    func groundGoesAlongWithAMessage() async throws {
        let lab = try ChatLab("ground-sent", history: fixture.history)
        defer { lab.close() }
        lab.holdUIKitTime()
        lab.setBottomInset(390)
        await lab.pass(800)
        lab.record()
        lab.nextFrame()
        lab.send(fixture.next, keyboardWasUp: true)
        await lab.pass(600)
        lab.stopRecording()
        let ground = lab.frames.map(\.ground)
        let most = zip(ground, ground.dropFirst()).map { abs($1 - $0) }.max() ?? 0
        #expect(most <= 75, "the ground moves by \(most) of 300pt in a frame")
        #expect(abs((ground.last ?? 0) - ground[0] - 300) <= ChatLab.pixel, "it gets there")
    }

    // The glide took the slide over, to follow it frame by frame: the messages stood still for two frames, under the bar,
    // and then made up for it in one.
    @Test(
        "A bar and the keyboard on their way at once: the messages go with both, nothing of them covered or gone",
        arguments: [0, 1, 3, 8], [true, false])
    func barAndKeyboard(framesBetween: Int, barFirst: Bool) async throws {
        let lab = try ChatLab("bar-keyboard-\(framesBetween)-\(barFirst)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.record()
        lab.nextFrame()
        let gap = lab.frames[0].ground + lab.frames[0].offset
        for (bar, bottom) in [(CGFloat(200), CGFloat(390)), (0, 90)] {
            lab.record()
            lab.nextFrame()
            let acts = [{ lab.setBar(bar) }, { lab.setBottomInset(bottom) }]
            (barFirst ? acts : acts.reversed()).first?()
            for _ in 0..<framesBetween { lab.nextFrame() }
            (barFirst ? acts : acts.reversed()).last?()
            await lab.pass(600)
            lab.stopRecording()
            let what = "the bar \(bar), the keyboard \(bottom)"
            let cut = lab.frames.map { gap - $0.ground - $0.offset }.max() ?? 0
            #expect(cut <= 2, "\(what): \(cut)pt of the last line are covered")
            #expect(abs(lab.dist) <= ChatLab.pixel, "\(what): at the bottom")
            lab.expectOneWayDown(what)
            lab.expectCleanFrames(what)
        }
    }

    @Test("All of a short chat fits once the keyboard is away: its glide and the keyboard do not take it past its top")
    func shortChat() async throws {
        let short = Array(fixture.history.prefix(2))
        let lab = try ChatLab("short", history: short)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        let content = lab.cv.contentSize.height
        let top = -lab.cv.contentInset.top
        // So high that it fits by 40 pt without the keyboard and the bar.
        let free = lab.cv.bounds.height + top - content
        try #require(free > 150, "a short chat: \(free) pt are free")
        lab.setBottomInset(free + 150)
        await lab.pass(600)
        lab.setBar(150)
        for _ in 0..<2 { lab.nextFrame() }
        lab.record()
        lab.setBar(150, bottom: 40)
        await lab.pass(600)
        lab.stopRecording()
        let past = top - (lab.frames.map(\.offset).min() ?? top)
        #expect(past <= ChatLab.pixel, "it is \(past)pt past its top")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom")
    }

    @Test("A command ends while a message has its menu open: the messages move along once the menu is closed")
    func barGoesUnderMenu() async throws {
        let lab = try ChatLab("bar-menu", history: fixture.history)
        defer { lab.close() }
        lab.setBar(36)
        await lab.pass(800)
        lab.holdUIKitTime()
        let menu = UIContextMenuConfiguration()
        lab.controller.collectionView(lab.cv, willDisplayContextMenu: menu, animator: nil)
        lab.setBar(0)
        lab.record()
        await lab.pass(100)
        let still = try #require(lab.frames.last?.offset)
        #expect(lab.frames.allSatisfy { abs($0.offset - still) <= ChatLab.pixel }, "nothing moves under the menu")
        lab.controller.collectionView(lab.cv, willEndContextMenuInteraction: menu, animator: nil)
        await lab.pass(400)
        lab.stopRecording()
        let steps = zip(lab.frames, lab.frames.dropFirst()).map { abs($1.offset - $0.offset) }
        #expect((steps.max() ?? 0) <= 9, "moves by \(steps.max() ?? 0) of 36pt in a frame")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectOneWayDown("a bar gone under a menu")
    }

    @Test(
        "Reading earlier messages as a bar over the composer comes and goes: nothing moves",
        arguments: [CGFloat(36), 200])
    func barWhileReading(height: CGFloat) async throws {
        let lab = try ChatLab("bar-reading-\(height)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.holdUIKitTime()
        lab.record()
        for bar in [height, 0, height] {
            lab.setBar(bar)
            await lab.pass(400)
        }
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "a bar while reading")
        lab.expectCleanFrames("a bar while reading")
        // It makes room for the keyboard, and is back once that is down.
        lab.setBar(0, bottom: 390)
        await lab.pass(400)
        lab.setBar(height, bottom: 90)
        await lab.pass(400)
        let end = try #require(lab.top(of: was.id))
        #expect(abs(end - was.top) <= ChatLab.pixel, "back where it was (\(was.top) → \(end))")
    }

    @Test(
        "A line more is written, or one less: the messages are there in the frame that shows it. Many cleared: they slide"
    )
    func lineWritten() async throws {
        let lab = try ChatLab("line-written", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.setBar(36, bottom: 390)
        await lab.pass(300)
        for written in [CGFloat(22), 44, 22] {
            lab.record()
            lab.setWritten(written)
            lab.stopRecording()
            let shown = try #require(lab.frames.first)
            #expect(abs(shown.offset - lab.maxY) <= ChatLab.pixel, "\(shown.offset), not \(lab.maxY)")
        }
        lab.setWritten(88)
        await lab.pass(300)
        lab.record()
        lab.nextFrame()
        lab.setWritten(0)
        await lab.pass(400)
        lab.stopRecording()
        lab.expectOneWayDown("many lines cleared")
        let steps = zip(lab.frames, lab.frames.dropFirst()).map { abs($1.offset - $0.offset) }
        #expect((steps.max() ?? 0) < 30, "\(steps.max() ?? 0) of 88pt in a frame")
    }

    @Test("A message sent fades in once: stored on the way, it does not begin again")
    func sentFadesInOnce() async throws {
        let lab = try ChatLab("fades-in", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.holdUIKitTime()
        lab.record()
        lab.send(fixture.next)
        await lab.pass(80)
        lab.vm.tell(.user(fixture.next.user))
        await lab.pass(400)
        lab.stopRecording()
        let shown = lab.frames.compactMap { $0.opacity[fixture.next.user.id]?.shown }
        #expect(shown.contains { $0 > 0.1 && $0 < 0.9 } && shown.last == 1, "it fades in: \(shown)")
        lab.expectCleanFrames("sent and stored")
    }

    @Test("A picture that shows stays while its message is laid out again")
    func pictureStays() async throws {
        let lab = try ChatLab("picture-stays", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.loadPictures()
        let path = LabFixture.imagePath(9)
        let row = try #require(
            lab.controller.rows.first { lab.controller.displayed[$0.id]?.containsImage(cacheKey: "fs:\(path)") == true }
        )
        let key = try #require(row.expansionKeys.first { $0.hasPrefix("turn:") })
        await lab.scroll(toTop: try #require(lab.rowFrame(row.id)).minY - 150)
        lab.record()
        for _ in 0..<2 {
            lab.controller.perform(.toggle(key), rowId: row.id)
            await lab.pass(200)
        }
        lab.stopRecording()
        #expect(lab.frames.allSatisfy { $0.pictures.contains { $0.key.hasPrefix(row.id) && $0.value } }, "it shows")
        lab.expectCleanFrames("a picture's message laid out again")
    }
}

extension ChatLab {
    /// Every picture of the conversation is there, loaded before.
    func loadPictures() async {
        let png = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
        }
        for layout in controller.displayed.values {
            for case .image(_, let node) in layout.nodes {
                _ = try? await appState.fileCache.decoded(
                    for: node.source.thumbCacheKey, maxPixelSize: node.maxPixelSize, topOnly: true, persistOnDisk: false
                ) { _ in png }
            }
        }
    }
}
