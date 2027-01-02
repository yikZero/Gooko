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
            if ending != .stoppedAtOnce { answer.append(lab.shownLine(words, in: turn.row) ?? .infinity) }
        }
        lab.record()
        lab.nextFrame()
        lab.end(turn, ending)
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

    // Nothing there is moved by the list: what is over the words is where it belongs, and was to come down to it.
    @Test(
        "A turn ends in a conversation that does not fill the screen: the question stays, and the words go up to it",
        arguments: [LabEnding.words, .steps, .stopped])
    func endsInAShortConversation(_ ending: LabEnding) async throws {
        let lab = try ChatLab("ends-short-\(ending)", history: [])
        defer { lab.close() }
        let turn = LabFixture.short(fixture.next, works: ending == .steps)
        lab.send(turn)
        try await lab.replay(turn, until: "answerEnd")
        await lab.pass(1500)
        lab.holdUIKitTime()
        var (question, answer): ([CGFloat], [CGFloat]) = ([], [])
        lab.onSample = { _ in
            question.append(lab.shownTop(of: turn.user.id) ?? .infinity)
            answer.append(lab.shownLine("要看的话", in: turn.row) ?? .infinity)
        }
        lab.record()
        lab.nextFrame()
        lab.end(turn, ending)
        await lab.pass(600)
        lab.stopRecording()
        let moved = question.map { abs($0 - question[0]) }.max() ?? .infinity
        #expect(moved <= ChatLab.pixel, "the question moved by \(moved)pt")
        let steps = zip(answer, answer.dropFirst()).map { $0 - $1 }
        let way = answer[0] - (answer.last ?? 0)
        if ending != .stopped { #expect(way > 15, "the words have somewhere to go") }
        #expect((steps.max() ?? 0) <= max(3, way / 4), "the words go up by \(steps.max() ?? 0) of \(way)pt in a frame")
        #expect((steps.min() ?? 0) >= -ChatLab.pixel, "and never down")
    }

    // It has another way to go than the words: "stopped" comes in between.
    @Test("A turn is stopped with a message waiting under it: the message does not jump", arguments: [true, false])
    func stopsOverAMessage(fillsTheScreen: Bool) async throws {
        let lab = try ChatLab("stops-over-\(fillsTheScreen)", history: fillsTheScreen ? fixture.history : [])
        defer { lab.close() }
        await lab.pass(800)
        let turn = LabFixture.short(fixture.next, works: false)
        lab.send(turn)
        try await lab.replay(turn, until: "answerEnd")
        lab.send(fixture.after)
        await lab.pass(1500)
        lab.holdUIKitTime()
        var waiting: [CGFloat] = []
        lab.onSample = { _ in waiting.append(lab.shownTop(of: fixture.after.user.id) ?? .infinity) }
        lab.record()
        lab.nextFrame()
        #expect(waiting[0] < .infinity, "the message shows")
        lab.end(turn, .stopped)
        await lab.pass(600)
        lab.stopRecording()
        let most = zip(waiting, waiting.dropFirst()).map { abs($1 - $0) }.max() ?? 0
        let way = abs((waiting.last ?? 0) - waiting[0])
        if fillsTheScreen { #expect(way > 10, "it has somewhere to go") }
        #expect(most <= max(3, way / 4), "the message goes \(most) of \(way)pt in a frame")
        lab.expectCleanFrames("stopped over a message")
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
        lab.onSample = { _ in answer.append(lab.shownLine("要看的话", in: turn.row) ?? .infinity) }
        lab.record()
        lab.nextFrame()
        lab.vm.tell(.at(.closing(answered: true), id: turn.id), [.assistant(turn.answer)])
        lab.send(fixture.after)
        await lab.pass(700)
        lab.stopRecording()
        let down = zip(answer, answer.dropFirst()).map { $1 - $0 }.max() ?? 0
        #expect(down <= ChatLab.pixel, "the last words go down by \(down)pt on their way up")
        let way = answer[0] - (answer.last ?? 0)
        #expect(way > 30, "they make room for the message")
        let most = zip(answer, answer.dropFirst()).map { $0 - $1 }.max() ?? 0
        #expect(most <= way / 4, "the last words go up by \(most) of \(way)pt in a frame")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("ended as the next is sent")
    }
}

extension ChatLab {
    func end(_ turn: LabFixture.Turn, _ ending: LabEnding) {
        let entry = turn.answer
        switch ending {
        case .words, .steps: vm.tell(.at(.closing(answered: true), id: turn.id), [.assistant(entry)])
        case .stopped, .stoppedAtOnce:
            vm.tell(
                nil,
                [
                    .assistant(
                        ProjectedAssistantEntry(
                            seq: entry.seq, id: entry.id, parts: ending == .stopped ? entry.parts : [],
                            stop: .aborted(leakedToolCall: nil), turn: entry.turn))
                ])
        }
    }

    /// Where the row of a message is on screen, on its way there too.
    func shownTop(of id: String) -> CGFloat? {
        guard
            let cell = cv.visibleCells.compactMap({ $0 as? ChatRowCell }).first(where: {
                !$0.isHidden && Self.message($0.rowView.currentRowId) == id
            })
        else { return nil }
        return (cell.layer.presentation() ?? cell.layer).frame.minY - cv.contentOffset.y
    }

    /// Where the line with `words` is drawn in the row `id`, on its way there too.
    func shownLine(_ words: String, in id: String) -> CGFloat? {
        func look(_ view: UIView) -> UIView? {
            if let text = view as? ChatTextView, text.textLayout?.attributed.string.contains(words) == true {
                return text
            }
            return view.isHidden ? nil : view.subviews.lazy.compactMap(look).first
        }
        for case let cell as ChatRowCell in cv.visibleCells where cell.rowView.currentRowId == id && !cell.isHidden {
            guard let line = look(cell.rowView) else { continue }
            let top = (cell.layer.presentation() ?? cell.layer).frame.minY - cv.contentOffset.y
            return top + (line.layer.presentation() ?? line.layer).frame.minY
        }
        return nil
    }
}
