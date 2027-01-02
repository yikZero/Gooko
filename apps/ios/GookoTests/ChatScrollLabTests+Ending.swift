import Testing
import UIKit

@testable import Gooko

// A turn is over and takes other room than while it went on, in the scroll lab: its reader looks at the last words.

extension LabFixture {
    /// A question answered in words alone, or after some work.
    static func short(_ turn: Turn, works: Bool) -> Turn {
        let text = "换好了，三处都指向新图标。\n\n要看的话，打开设置里的关于页。"
        let answer = turn.answer
        return Turn(
            user: turn.user, rounds: works ? turn.rounds : [],
            answer: ProjectedAssistantEntry(
                seq: answer.seq, id: answer.id, timestamp: answer.timestamp,
                parts: [.text(text: text, id: "answer-short")], turnMs: works ? 24_000 : nil, turn: answer.turn,
                reply: TurnReply(from: "answer-short", done: true)))
    }
}

/// How a turn comes to its end.
enum LabEnding: CaseIterable {
    /// The line over the answer goes.
    case words
    /// What it did goes into its head.
    case steps
    /// Under the words comes that it was stopped.
    case stopped
    /// The same, and nothing was said yet.
    case stoppedAtOnce
}

extension ChatScrollLabTests {
    // What stood around the last words was in its new place in one frame: 36 pt for the line of a plain answer.
    @Test("A turn ends while its reader follows: nothing on screen jumps to its place", arguments: LabEnding.allCases)
    func endsWithoutAJump(_ ending: LabEnding) async throws {
        let lab = try ChatLab("ends-\(ending)", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let turn = LabFixture.short(fixture.next, works: ending == .steps)
        lab.send(turn)
        try await lab.replay(turn, until: ending == .stoppedAtOnce ? "answerStart" : "answerEnd")
        // Not on the heels of the message sent: what comes then glides in with it.
        await lab.pass(1500)
        lab.holdUIKitTime()
        let asked = turn.user.id
        let words = "要看的话"
        #expect(try #require(lab.shownTop(of: asked)) > lab.cv.contentInset.top, "the question shows above the answer")
        var (question, answer): ([CGFloat], [CGFloat]) = ([], [])
        lab.onSample = { _ in
            question.append(lab.shownTop(of: asked) ?? .infinity)
            if ending != .stoppedAtOnce { answer.append(lab.line(words, in: turn.row) ?? .infinity) }
        }
        lab.record()
        lab.nextFrame()
        let entry = turn.answer
        switch ending {
        case .words, .steps: lab.vm.tell(.at(.closing(answered: true), id: turn.id), [.assistant(entry)])
        case .stopped, .stoppedAtOnce:
            lab.vm.tell(
                nil,
                [
                    .assistant(
                        ProjectedAssistantEntry(
                            seq: entry.seq, id: entry.id, parts: ending == .stopped ? entry.parts : [],
                            stop: .aborted(leakedToolCall: nil), turn: entry.turn))
                ])
        }
        await lab.pass(600)
        lab.stopRecording()
        // Of a turn stopped as it writes a line goes over its words and one comes under them: what is above hardly moves.
        let moves = ending == .stopped ? answer : question
        let way = abs(try #require(moves.last) - moves[0])
        #expect(way > 15, "something has somewhere to go")
        for (what, places) in [("the question", question), ("the last words", answer)] {
            let steps = zip(places, places.dropFirst()).map { $1 - $0 }
            let most = steps.map(abs).max() ?? 0
            #expect(most <= max(3, way / 4), "\(what): \(most) of \(way)pt in a frame")
            let (down, up) = (steps.max() ?? 0, -(steps.min() ?? 0))
            // The list's own frames come to whole pixels, Core Animation's do not.
            #expect(min(down, up) <= 1, "\(what): one way, not \(down) down and \(up) up")
        }
        if ending == .words || ending == .steps {
            let moved = answer.map { abs($0 - answer[0]) }.max() ?? .infinity
            #expect(moved <= ChatLab.pixel, "the answer moved by \(moved)pt")
        }
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("ended")
    }

    @Test("A turn ends as the next message is sent: the last words go one way")
    func endsAsTheNextIsSent() async throws {
        let lab = try ChatLab("ends-next", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let turn = LabFixture.short(fixture.next, works: false)
        lab.send(turn)
        try await lab.replay(turn, until: "answerEnd")
        await lab.pass(1500)
        lab.holdUIKitTime()
        var answer: [CGFloat] = []
        lab.onSample = { _ in answer.append(lab.line("要看的话", in: turn.row) ?? .infinity) }
        lab.record()
        lab.nextFrame()
        lab.vm.tell(.at(.closing(answered: true), id: turn.id), [.assistant(turn.answer)])
        lab.send(fixture.after)
        await lab.pass(700)
        lab.stopRecording()
        let down = zip(answer, answer.dropFirst()).map { $1 - $0 }.max() ?? 0
        #expect(down <= ChatLab.pixel, "the last words go down by \(down)pt on their way up")
        #expect(answer[0] - (answer.last ?? 0) > 30, "they make room for the message")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("ended as the next is sent")
    }
}

extension ChatLab {
    /// Where the row of a message is on screen, on its way there too.
    func shownTop(of id: String) -> CGFloat? {
        guard
            let cell = cv.visibleCells.compactMap({ $0 as? ChatRowCell }).first(where: {
                !$0.isHidden && Self.message($0.rowView.currentRowId) == id
            })
        else { return nil }
        return (cell.layer.presentation() ?? cell.layer).frame.minY - cv.contentOffset.y
    }
}
