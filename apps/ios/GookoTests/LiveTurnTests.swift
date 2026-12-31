import Foundation
import Testing
import UIKit

@testable import Gooko

/// What a turn shows from its first step to its answer: one head, the latest thing said, the step it is on.
@Suite("A turn at work")
struct LiveTurnTests {
    private func call(_ id: String, running: Bool = false) -> ProcessStep {
        .tool(
            id: id, name: "bash", summary: id, isError: false, output: running ? nil : "ok", isRunning: running,
            detail: ToolStepDetail(label: ToolStepLabel(verb: .run, target: id, activity: .command), input: id))
    }

    private func steps(_ id: String, running: Bool = false) -> TurnSegment {
        .process(id: "p-\(id)", steps: [call(id, running: running)])
    }

    private func said(_ words: String) -> TurnSegment { .text(id: "t-\(words)", markdown: words) }

    private func rows(
        _ stored: [TurnSegment], draft: [TurnSegment] = [], generating: Bool = true, compacting: Bool = false,
        retry: RetryStatus? = nil, steers: [SendingMessage] = [], steered: Set<String> = [],
        after: [DisplayItem] = [], stop: EntryStop? = nil,
        fold: (([TurnSegment], Bool) -> MessageParser.LiveFold?)? = nil
    ) -> [ChatRow] {
        let turn: [DisplayItem] =
            stored.isEmpty
            ? [] : [.assistant(id: "a", segments: stored, toolImages: [], stop: stop, files: [:], durationMs: 90_000)]
        return ChatRow.rows(
            items: [.user(id: "u", text: "Go", files: [], answers: [])] + turn + after, draft: draft,
            isGenerating: generating, isCompacting: compacting, retry: retry,
            fold: fold ?? MessageParser.LiveFold.due, steers: steers, steeredTurns: steered)
    }

    /// What stands under the person's message, line by line; `open`: with the head's steps.
    private func texts(_ rows: [ChatRow], open: Bool = false) -> [String] {
        rows.dropFirst().flatMap { row -> [String] in
            let layout = ChatRowLayoutEngine.layout(
                row,
                context: ChatLayoutContext(
                    width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)),
                    expanded: open ? Set(row.expansionKeys) : [], elapsedSec: row.isLiveWorking ? 5 : nil))
            return layout.nodes.compactMap {
                if case .text(_, let text) = $0 { text.attributed.string } else { nil }
            }
        }
    }

    @Test("It shows its head once, the latest thing said and the step it is on, whatever came before")
    func fromFirstStepToAnswer() {
        L10n.withLanguage(.zhHans) {
            let head = "处理中 5 秒"
            #expect(texts(rows([], draft: [steps("one", running: true)])) == [head, "正在运行 one"])
            #expect(texts(rows([steps("one")])) == [head, "运行 one"])
            // Its first words are written below the head: the steps before them go under it.
            #expect(texts(rows([steps("one")], draft: [said("First.")])) == [head, "First."])
            let first = [steps("one"), said("First."), steps("two")]
            #expect(texts(rows(first)) == [head, "First.", "运行 two"])
            // The next words are not whole yet: the last ones stay, and only then go.
            #expect(texts(rows(first, draft: [said("Second")])) == [head, "First.", "Second"])
            #expect(
                texts(rows(first, draft: [said("Second."), steps("three", running: true)])) == [
                    head, "Second.", "正在运行 three",
                ])
            let second = first + [said("Second."), steps("three")]
            #expect(texts(rows(second)) == [head, "Second.", "运行 three"])
            // Whole without a step after them, as before a question to its person: they take the place too.
            #expect(texts(rows(first + [said("Second.")])) == [head, "Second."])
            // All of it is under the head.
            let opened = texts(rows(second), open: true)
            #expect(opened == [head, "运行 one", "First.", "运行 two", "Second.", "运行 three"])
            // The answer is written under the same head, which then says how long all of it took.
            #expect(texts(rows(second, draft: [said("Done")])) == [head, "Second.", "Done"])
            #expect(texts(rows(second + [said("Done.")], generating: false)) == ["已处理 1 分 30 秒", "Done."])
        }
    }

    @Test("A turn that begins with words gets its head with the first step, and one of words alone has none")
    func beginsWithWords() {
        L10n.withLanguage(.zhHans) {
            #expect(texts(rows([], draft: [said("I look first.")])) == ["I look first."])
            let turn = [said("I look first."), steps("one")]
            #expect(texts(rows(turn)) == ["处理中 5 秒", "I look first.", "运行 one"])
            #expect(texts(rows(turn), open: true) == texts(rows(turn)))
        }
    }

    @Test("Memory organized once, twice or right before the end leaves one head and changes no other line")
    func organized() {
        L10n.withLanguage(.zhHans) {
            func memory(_ id: String) -> ProcessStep { .organized(id: id, summary: "要点") }
            let turn: [TurnSegment] = [
                .process(id: "p", steps: [call("one"), memory("k1")]), said("First."),
                .process(id: "q", steps: [call("two"), memory("k2")]),
            ]
            let head = "处理中 5 秒"
            #expect(texts(rows([steps("one")], compacting: true)) == [head, "正在整理对话记忆…"])
            #expect(texts(rows(turn)) == [head, "First.", "思考中…"])
            #expect(texts(rows(turn + [said("Second.")], compacting: true)) == [head, "Second.", "正在整理对话记忆…"])
            // The answer, and only then the memory: it stays the answer.
            let over = turn + [said("Done."), .process(id: "r", steps: [memory("k3")])]
            #expect(texts(rows(over, generating: false)) == ["已处理 1 分 30 秒", "Done."])
            let opened = texts(rows(over, generating: false), open: true)
            #expect(opened.filter { $0 == "已整理对话记忆" }.count == 3)
            // Of a turn that did nothing else there is nothing to head.
            #expect(texts(rows([said("Hi."), .process(id: "r", steps: [memory("k")])], generating: false)) == ["Hi."])
        }
    }

    @Test(
        "Its person writes while its memory is organized: the part above keeps what it showed, their message goes below"
    )
    func interjection() {
        L10n.withLanguage(.zhHans) {
            let turn = [steps("one"), said("First."), steps("two"), said("Second."), steps("three")]
            let steer = SendingMessage(key: "k1", mode: "steer", text: "In blue", files: [], ownWords: true)
            let organizing = rows(turn, compacting: true, steers: [steer])
            #expect(texts(organizing) == ["处理中 5 秒", "Second.", "正在整理对话记忆…", "In blue"])
            let height = { (rows: [ChatRow]) in
                ChatRowLayoutEngine.layout(
                    rows[1],
                    context: ChatLayoutContext(
                        width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: [])
                ).height
            }
            // The message lands, and the turn goes on below it: one head for each part.
            let after: [DisplayItem] = [
                .user(id: "u2", text: "In blue", files: [], answers: []),
                .assistant(id: "b", segments: [steps("four")], toolImages: [], files: [:]),
            ]
            let landed = rows(turn, steered: ["a"], after: after)
            #expect(
                texts(landed) == ["已处理 1 分 30 秒", "Second.", "运行 three", "In blue", "处理中 5 秒", "运行 four"])
            #expect(height(landed) == height(organizing))
        }
    }

    @Test("A retry is what the turn is on, and says no error; words half written before it stay")
    func retries() {
        L10n.withLanguage(.zhHans) {
            let retry = RetryStatus(attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: "Service unavailable")
            let line = "正在重试（2/3）…"
            #expect(texts(rows([steps("one")], retry: retry)) == ["处理中 5 秒", line])
            #expect(texts(rows([], retry: retry)) == ["处理中 5 秒", line])
            let turn = [steps("one"), said("First."), steps("two")]
            #expect(texts(rows(turn, retry: retry)) == ["处理中 5 秒", "First.", line])
            #expect(texts(rows(turn, draft: [said("Sec")], retry: retry)) == ["处理中 5 秒", "First.", "Sec", line])
            // The answer that failed is stored with its error, which is said once no other try comes.
            let failed = EntryStop.error(message: "Out of service", raw: "")
            #expect(texts(rows(turn, retry: retry, stop: failed)) == ["处理中 5 秒", "First.", line])
            #expect(texts(rows(turn, stop: failed)) == ["处理中 5 秒", "First.", "运行 two"])
            // Also with no steps to head, as the next try is written.
            #expect(!texts(rows([said("Half")], draft: [said("Again")], stop: failed)).contains("Out of service"))
            #expect(texts(rows(turn, generating: false, stop: failed)).last == "Out of service")
        }
    }

    @Test("What its reader scrolled up to does not fold under them, and does once they are back")
    func foldWaitsForTheReader() {
        L10n.withLanguage(.zhHans) {
            var fold = LiveTurnFold()
            let first = [steps("one"), said("First."), steps("two")]
            let second = first + [said("Second."), steps("three")]
            func shown(_ segments: [TurnSegment], follows: Bool, turn: String = "u") -> [String] {
                texts(rows(segments, fold: { fold.next($0, writes: $1, turn: turn, follows: follows) }))
            }
            let head = "处理中 5 秒"
            #expect(shown(first, follows: true) == [head, "First.", "运行 two"])
            #expect(shown(second, follows: false) == [head, "First.", "运行 two", "Second.", "运行 three"])
            #expect(shown(second, follows: true) == [head, "Second.", "运行 three"])
            // Another turn begins with its own, also under who does not follow it.
            #expect(shown(first, follows: false, turn: "u2") == [head, "First.", "运行 two"])
        }
    }

    @Test("The words that are read stand where they stood while the step under them changes and is followed by others")
    func wordsStay() {
        func place(_ rows: [ChatRow]) -> CGFloat? {
            let layout = ChatRowLayoutEngine.layout(
                rows[1],
                context: ChatLayoutContext(
                    width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: []))
            return layout.nodes.compactMap { node -> CGFloat? in
                if case .text(let frame, let text) = node, text.attributed.string == "First." {
                    frame.minY
                } else {
                    nil
                }
            }.first
        }
        let turn = [steps("one"), said("First.")]
        let states = [
            rows(turn + [steps("two", running: true)]), rows(turn + [steps("two")]),
            rows(turn + [steps("two")], compacting: true), rows(turn + [steps("two")], draft: [said("Second")]),
        ]
        #expect(Set(states.map(place)).count == 1 && place(states[0]) != nil)
    }
}
