import Testing
import UIKit

@testable import Gooko

// A turn that is done folds into its head, in the scroll lab: the one time a conversation gets shorter by itself.

extension ChatLab {
    /// Where the line with `words` is on screen: its top, in the row `id`.
    func line(_ words: String, in id: String) -> CGFloat? {
        guard let row = top(of: id), let layout = controller.displayed[id] else { return nil }
        for case .text(let frame, let text) in layout.nodes where text.attributed.string.contains(words) {
            return row + frame.minY
        }
        return nil
    }

    func height(of id: String) -> CGFloat { controller.displayed[id]?.height ?? 0 }
}

/// What comes in the same moment as a turn folds.
enum LabMeanwhile: CaseIterable {
    case nothing, nextMessage, opened, turned, keyboard

    @MainActor
    func happens(_ lab: ChatLab, _ turn: LabFixture.Turn, next: LabFixture.Turn) {
        switch self {
        case .nothing: break
        case .nextMessage: lab.send(next)
        case .opened: lab.controller.perform(.toggle(ChatRow.turnKey(turn.row)), rowId: turn.row)
        case .turned: lab.resize(CGSize(width: 852, height: 393), top: 60)
        case .keyboard: lab.setBottomInset(400)
        }
    }
}

extension ChatScrollLabTests {
    @Test("Done while its reader follows: all it did goes into its head, and the answer they look at does not move")
    func foldsUnderTheAnswer() async throws {
        let lab = try ChatLab("folds", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answerEnd")
        let row = fixture.next.row
        let words = "补充说明 6"
        let (was, height) = (try #require(lab.line(words, in: row)), lab.height(of: row))
        lab.shot("before")
        var seen: [CGFloat] = []
        lab.onSample = { _ in seen.append(lab.line(words, in: row) ?? .infinity) }
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.shot("folded")
        #expect(lab.height(of: row) < height - 50, "it folded: \(height) → \(lab.height(of: row))")
        let moved = seen.map { abs($0 - was) }.max() ?? .infinity
        #expect(moved <= ChatLab.pixel, "the answer moved by \(moved)pt")
        lab.expectFollowed("folding")
        lab.expectCleanFrames("folding")
    }

    @Test("Done while its reader is further up in it: it stays as it is, and folds once they are back at the bottom")
    func foldsOnceBack() async throws {
        let lab = try ChatLab("folds-once-back", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answerEnd")
        let (row, said) = (fixture.next.row, "我先看看相关代码。")
        await lab.scroll(by: try #require(lab.line(said, in: row)) - 300)
        let (was, height) = (try #require(lab.line(said, in: row)), lab.height(of: row))
        var seen: [CGFloat] = []
        lab.onSample = { _ in seen.append(lab.line(said, in: row) ?? .infinity) }
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        let moved = seen.map { abs($0 - was) }.max() ?? .infinity
        #expect(moved <= ChatLab.pixel, "the line read moved by \(moved)pt")
        #expect(abs(lab.height(of: row) - height) < 1, "nothing of it went: \(height) → \(lab.height(of: row))")
        lab.expectCleanFrames("done while read")

        lab.onSample = nil
        lab.record()
        lab.controller.scrollToBottom()
        await lab.pass(1500)
        lab.stopRecording()
        #expect(lab.height(of: row) < height - 50, "back at the bottom it folds")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectNeverPastEnd("folding once back")
        lab.expectCleanFrames("folding once back")
    }

    @Test("A menu opens in the moment it is done: nothing folds under it, and it does once that is closed")
    func foldsOnceLetGo() async throws {
        let lab = try ChatLab("folds-once-let-go", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answerEnd")
        let (row, words) = (fixture.next.row, "补充说明 6")
        let (was, height) = (try #require(lab.line(words, in: row)), lab.height(of: row))
        lab.vm.tell(.at(.closing(answered: true), id: fixture.next.id), [.assistant(fixture.next.answer)])
        // Its rows are being laid out, folded.
        lab.controller.scheduleUpdate()
        lab.controller.holdStill(true)
        await lab.pass(600)
        #expect(abs(lab.height(of: row) - height) < 1, "it stays: \(height) → \(lab.height(of: row))")
        #expect(abs(try #require(lab.line(words, in: row)) - was) <= ChatLab.pixel)
        lab.controller.holdStill(false)
        await lab.pass(600)
        #expect(lab.height(of: row) < height - 50, "it folds with nothing else to bring it about")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test(
        "Something else in the moment it folds: nothing is blank, doubled or off its place, and it ends where it should",
        arguments: LabMeanwhile.allCases)
    func foldsMeanwhile(_ what: LabMeanwhile) async throws {
        let lab = try ChatLab("folds-and-\(what)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "answerEnd")
        lab.record()
        let stored = fixture.next
        lab.vm.tell(.at(.closing(answered: true), id: stored.id), [.assistant(stored.answer)])
        what.happens(lab, stored, next: fixture.after)
        await lab.pass(700)
        lab.vm.tell(nil)
        if what == .nextMessage { try await lab.replay(fixture.after, until: "text") }
        await lab.pass(600)
        lab.stopRecording()
        lab.shot("after")
        let opened = lab.controller.expanded.contains(ChatRow.turnKey(stored.row))
        #expect(opened == (what == .opened))
        #expect((lab.line("我先看看相关代码。", in: stored.row) != nil) == opened, "what it said shows only opened")
        if what != .opened { #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))") }
        lab.expectCleanFrames("folding and \(what)")
    }

    @Test("The latest turn broke off: what it did stays, until its person goes on")
    func brokenStaysOpen() async throws {
        let lab = try ChatLab("broken-stays", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "result2")
        let (row, end) = (fixture.next.row, fixture.next.rounds[1].assistant)
        lab.record()
        lab.vm.tell(
            nil,
            [
                .assistant(
                    ProjectedAssistantEntry(
                        seq: end.seq, id: end.id, parts: [], stop: .error(message: "服务器没有回应", raw: "502"),
                        turn: end.turn))
            ])
        await lab.pass(600)
        #expect(lab.line("我先看看相关代码。", in: row) != nil, "all of it shows")
        lab.send(fixture.after)
        try await lab.replay(fixture.after, until: "text")
        lab.stopRecording()
        #expect(lab.line("我先看看相关代码。", in: row) == nil, "it folded")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectNeverPastEnd("going on")
        lab.expectCleanFrames("going on")
    }
}
