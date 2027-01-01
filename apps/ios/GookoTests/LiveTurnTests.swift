import Foundation
import Testing
import UIKit

@testable import Gooko

/// What a turn shows from its first step to its answer: one head, all it said, and under each thing one line of steps.
@Suite("A turn at work")
struct LiveTurnTests {
    private func steps(_ id: String, _ more: ProcessStep..., running: Bool = false) -> TurnSegment {
        .process(id: "p-\(id)", steps: [.command(id, running: running)] + more)
    }

    private func said(_ words: String) -> TurnSegment { .text(id: "t-\(words)", markdown: words) }

    private let head = "处理中 5 秒"

    @Test(
        "At work it only grows: what it said stays, its steps are one line under it, and the last line is what it does")
    func onlyGrows() {
        L10n.withLanguage(.zhHans) {
            #expect(ChatRow.turn([], live: .at()).lines() == [head])
            #expect(ChatRow.turn([steps("one", running: true)], live: .working("one")).lines() == [head, "one"])
            // Its first words are written: what came before them has its line.
            #expect(ChatRow.turn([steps("one")], live: .saying("First.")).lines() == [head, "one", "First."])
            let first = [steps("one"), said("First."), steps("two", .command("three"))]
            let second = first + [said("Second."), steps("four", running: true)]
            #expect(
                ChatRow.turn(second, live: .working("four")).lines() == [
                    head, "one", "First.", "运行 2 条命令", "Second.", "four",
                ])
            // Each state shows all that the one before it did, but for its last line.
            let states: [ChatRow] = [
                .turn([steps("one")], live: .saying("First.")),
                .turn([steps("one"), said("First."), steps("two", running: true)], live: .working("two")),
                .turn(first, live: .at(.thinking(part: nil))),
                .turn(first, live: .saying("Second.")),
                .turn(second, live: .working("four")),
            ]
            for (before, after) in zip(states, states.dropFirst()) {
                let kept = before.lines().filter { ["First.", "one", "Second."].contains($0) }
                #expect(after.lines().filter(kept.contains) == kept)
            }
        }
    }

    @Test("Over, it folds into how long it took with its answer under that, and opened it is what it was at work")
    func folds() {
        L10n.withLanguage(.zhHans) {
            let turn = [steps("one"), said("First."), steps("two"), said("Done.")]
            let over = ChatRow.turn(turn, ms: 90_000)
            #expect(over.lines() == ["用时 1 分 30 秒", "Done."])
            #expect(over.lines(open: true) == ["用时 1 分 30 秒", "one", "First.", "two", "Done."])
            // Words alone have no head.
            #expect(ChatRow.turn([said("Hi.")], ms: 90_000).lines() == ["Hi."])
            // While its answer is being looked at it is over already (`ConversationViewModel.isAtWork`), and its last words
            // are written in the place they have then.
            #expect(ChatRow.turn(turn.dropLast(), live: .saying("Done.")).lines().last == "Done.")
        }
    }

    @Test("Stopped or broken off, the latest one stays open and says so; once its person goes on it folds")
    func brokenOff() {
        L10n.withLanguage(.zhHans) {
            let turn = [steps("one"), said("First."), steps("two")]
            let error = EntryStop.error(message: "Out of service", raw: "")
            let latest = ChatRow.turn(turn, stop: error, ms: 90_000)
            #expect(latest.lines() == ["用时 1 分 30 秒", "one", "First.", "two", "Out of service"])
            let earlier = ChatRow.turn(turn, stop: error, ms: 90_000, isLatest: false)
            #expect(!earlier.lines().contains("one") && earlier.lines(open: true).contains("one"))
            // No answer came of it: what it said last is not taken for one.
            #expect(!earlier.lines().contains("First."))
        }
    }

    @Test("Memory organized once, twice or right before the end leaves one head and changes no other line")
    func organized() {
        L10n.withLanguage(.zhHans) {
            func memory(_ id: String) -> ProcessStep { .organized(id: id, summary: "要点") }
            let turn: [TurnSegment] = [
                .process(id: "p", steps: [.command("one"), memory("k1")]), said("First."),
                .process(id: "q", steps: [.command("two"), memory("k2")]),
            ]
            let organizing = LiveTurn.at(.organizing(reason: "threshold"))
            #expect(ChatRow.turn([steps("one")], live: organizing).lines() == [head, "正在整理对话记忆…"])
            #expect(
                ChatRow.turn(turn, live: organizing).lines().filter { $0 == head || $0 == "First." } == [
                    head, "First.",
                ])
            // The answer, and only then the memory: it stays the answer, and nothing stands under it.
            let over = ChatRow.rows(items: [
                .assistant(
                    id: "a", segments: turn + [said("Done."), .process(id: "r", steps: [memory("k3")])], toolImages: [],
                    files: [:], durationMs: 90_000,
                    facts: TurnFacts(turn: "t", reply: TurnReply(from: "t-Done.", done: true)))
            ])[0]
            #expect(over.lines() == ["用时 1 分 30 秒", "Done."])
            #expect(over.lines(open: true).last == "Done.")
            // Of a turn that did nothing else there is nothing to head, and the memory still goes before the answer.
            let alone = ChatRow.rows(items: [
                .assistant(
                    id: "a", segments: [said("Hi."), .process(id: "r", steps: [memory("k")])], toolImages: [],
                    files: [:],
                    facts: TurnFacts(turn: "t", reply: TurnReply(from: "t-Hi.", done: true)))
            ])[0]
            #expect(alone.lines() == ["已整理对话记忆", "Hi."])
        }
    }

    @Test(
        "Its person writes while it works: the part above keeps what it showed, and what comes next is under their message"
    )
    func interjection() {
        L10n.withLanguage(.zhHans) {
            let turn = [steps("one"), said("First."), steps("two")]
            let item = DisplayItem.assistant(
                id: "a", segments: turn, toolImages: [], files: [:], durationMs: 90_000,
                facts: TurnFacts(turn: "t", reply: TurnReply(from: "t-First.", done: false), lastSeq: 5))
            let steer = SendingMessage(key: "k1", mode: "steer", text: "In blue", files: [], ownWords: true)
            // It is sent while the next words are written: they end, and stay.
            let sent = ChatRow.rows(items: [item], live: .saying("Second."), steers: [steer])
            #expect(sent.map(\.id).count == 3 && sent.last?.id == ChatRow.nextId)
            #expect(sent[0].lines() == ["用时 1 分 30 秒", "one", "First.", "two", "Second."])
            // It lands: the same run goes on, so nothing above it folds.
            let after: [DisplayItem] = [
                item, .user(id: "u2", text: "In blue", files: [], answers: []),
                .assistant(
                    id: "b", segments: [steps("four", running: true)], toolImages: [], files: [:],
                    facts: TurnFacts(turn: "t2", lastSeq: 7)),
            ]
            let goesOn = LiveTurn.at(.working(calls: ["four"]), id: "t2", runs: ["four"], after: 1)
            let landed = ChatRow.rows(items: after, live: goesOn)
            #expect(landed[0].lines() == ["用时 1 分 30 秒", "one", "First.", "two"])
            #expect(landed[2].lines() == [head, "four"])
            // All of it is over: it folds, and as no answer came of it, what it said last stays.
            #expect(ChatRow.rows(items: after)[0].lines() == ["用时 1 分 30 秒", "First."])
        }
    }

    @Test("A retry is what the turn is on, and says no error; the words before it stay")
    func retries() {
        L10n.withLanguage(.zhHans) {
            let retry = LiveTurn.at(.retrying(attempt: 2, of: 3))
            let line = "正在重试（2/3）…"
            #expect(ChatRow.turn([], live: retry).lines() == [head, line])
            let turn = [steps("one"), said("First."), steps("two")]
            let failed = EntryStop.error(message: "Out of service", raw: "")
            #expect(ChatRow.turn(turn, live: retry).lines() == [head, "one", "First.", line])
            // The answer that failed is stored with its error, which is said once no other try comes.
            #expect(ChatRow.turn(turn, live: retry, stop: failed).lines() == [head, "one", "First.", line])
            #expect(!ChatRow.turn(turn, live: .saying("Again"), stop: failed).lines().contains("Out of service"))
            #expect(ChatRow.turn(turn, stop: failed).lines().last == "Out of service")
        }
    }

    @Test("What its reader scrolled up to does not fold under them, and does once they are back")
    func foldWaitsForTheReader() {
        var folds = TurnFolds()
        func isFolded(due: Bool, follows: Bool) -> Bool { folds.folds("a", isDue: due, follows: follows) }
        let open = ChatRow.turn([steps("one"), said("First.")], follows: false)
        #expect(!isFolded(due: false, follows: true))
        folds.shown([open])
        #expect(!isFolded(due: true, follows: false))
        #expect(isFolded(due: true, follows: true))
        // Worked out and not shown yet: who takes hold of the list now still has it open.
        #expect(!isFolded(due: true, follows: false))
        // Once folded it is not opened by who scrolls up.
        folds.shown([.turn([steps("one"), said("First.")])])
        #expect(isFolded(due: true, follows: false))
        // Over while another part of the conversation was on screen: nobody was reading it.
        folds.shown([open])
        folds.shown([])
        #expect(isFolded(due: true, follows: false))
        // One that was over as the conversation was opened was never seen open.
        #expect(TurnFolds().folds("old", isDue: true, follows: false))
    }

    @Test("The words that are read stand where they stood while the step under them changes and is followed by others")
    func wordsStay() {
        func place(_ row: ChatRow) -> CGFloat? {
            row.drawn().nodes.compactMap { node -> CGFloat? in
                if case .text(let frame, let text) = node, text.attributed.string == "First." {
                    frame.minY
                } else {
                    nil
                }
            }.first
        }
        let turn = [steps("one"), said("First.")]
        let states: [ChatRow] = [
            .turn(turn + [steps("two", running: true)], live: .working("two")),
            .turn(turn + [steps("two")], live: .at(.thinking(part: nil))),
            .turn(turn + [steps("two")], live: .at(.organizing(reason: "threshold"))),
            .turn(turn + [steps("two")], live: .saying("Second")),
        ]
        #expect(Set(states.map(place)).count == 1 && place(states[0]) != nil)
    }

    @Test("A line says the step before for half a second, and only then what has no name of its own")
    func saysAfterAWhile() {
        L10n.withLanguage(.zhHans) {
            let turn = [steps("one")]
            let thinking = LiveTurn.at(.thinking(part: nil), since: 1000)
            #expect(ChatRow.turn(turn, live: thinking, now: 1100).lines() == [head, "one"])
            #expect(ChatRow.turn(turn, live: thinking, now: 1100).work?.changesAt == 1000 + NowLine.saysAfterMs)
            #expect(ChatRow.turn(turn, live: thinking, now: 1600).lines() == [head, "思考中"])
        }
    }

    @Test("It counts each second from when the server says it began, also a little ahead of this device's clock")
    func counts() {
        let run: Double = 1_765_000_000_000
        func next(_ clock: LiveTurn.Clock, at now: Double) -> Double? {
            ChatRow.turn([], live: .at(clock: clock), now: now).work?.nextChange(after: now)
        }
        #expect(next(.since(run), at: run + 2_400) == run + 3_000)
        #expect(next(.since(run), at: run - 300) == run + 1_000)
        // It stands while its person is waited for.
        #expect(next(.stands(ms: 4_000), at: run) == nil)
    }
}
