import Testing
import UIKit

@testable import Gooko

@Suite("What a reply and the results before it say at rest")
@MainActor
struct ChatAnsweredTests {
    private let step = ProcessStep.tool(
        id: "t", name: "bash", summary: "Ran", isError: false, output: "ok", isRunning: false, detail: nil)

    private func reply(_ id: String, stop: EntryStop? = nil) -> DisplayItem {
        .assistant(
            id: id,
            segments: [
                .process(id: "p-\(id)", steps: [step]), .text(id: "t-\(id)", markdown: "Done, two were fixed."),
            ],
            toolImages: [], stop: stop, files: [:], durationMs: 52_000)
    }
    private func message(_ id: String) -> DisplayItem {
        .user(id: id, text: "And the rest?", files: [], answers: [])
    }
    private func results(_ id: String, _ titles: [String], errors: Int = 0) -> DisplayItem {
        let cards = titles.map {
            RunResultCardItem(
                conversationId: "c", title: $0, state: errors > 0 ? .error : .done, reply: "Report of \($0)", at: 1)
        }
        let line = TriggerLine.results(
            ofTasks: true, count: titles.count, name: titles[0], errors: errors, stopped: 0)
        return .runResultCards(
            id: id, cards: cards,
            closed: SystemTriggerItem(id: id, line: line, cards: cards, body: "", absorbable: true), time: "10:00")
    }
    private func rows(_ items: [DisplayItem]) -> [ChatRow] {
        ChatRow.rows(items: items, draft: [], isGenerating: false, isCompacting: false)
    }
    private func words(_ row: ChatRow, expanded: Set<String> = []) -> [String] {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: expanded)
        return ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap {
            if case .text(_, let text) = $0 { text.attributed.string } else { nil }
        }
    }
    private var worked: String { L10n.t("process.processed", MessageParser.formatTurnDuration(52_000)) }

    @Test("The line of the steps is over every reply, and opens them there")
    func everyReply() throws {
        let shown = rows([reply("a"), message("u"), reply("b")])
        for row in [shown[0], shown[2]] {
            #expect(words(row).first == worked)
            let key = try #require(row.expansionKeys.first { $0.hasPrefix("proc:") })
            let opened = words(row, expanded: [key])
            #expect(opened.first == worked)
            #expect(opened.count > words(row).count, "its steps are open")
            #expect(opened.last == words(row).last, "over the reply, not under it")
        }
    }

    @Test("A turn that was stopped keeps its line, which says so")
    func stoppedReply() {
        let shown = rows([reply("a", stop: .aborted()), message("u"), reply("b")])
        #expect(words(shown[0]).first?.contains(L10n.t("chat.row.stopped")) == true)
    }

    @Test("Results the turn takes in are counted in its head, and open there with their steps")
    func resultsInHead() throws {
        try L10n.withLanguage(.en) {
            let shown = rows([results("n", ["Offline maps", "Fix login"]), reply("a")])
            #expect(shown.count == 1)
            #expect(words(shown[0]).first == Facts.line(["2 tasks reported back", worked]))
            #expect(!words(shown[0]).contains("Offline maps"))
            let key = try #require(shown[0].expansionKeys.first { $0.hasPrefix("proc:") })
            let opened = words(shown[0], expanded: [key])
            for word in ["Offline maps", "Fix login", "Report of Fix login"] { #expect(opened.contains(word)) }
        }
    }

    @Test("Results no reply followed say which task they are of, and how one ended that did not end well")
    func resultsWithoutReply() {
        L10n.withLanguage(.en) {
            let alone = rows([results("n", ["Offline maps"], errors: 1)])[0]
            #expect(words(alone) == ["Task “Offline maps” failed"])
            #expect(words(alone, expanded: Set(alone.expansionKeys)).contains("Report of Offline maps"))
            let stopped = rows([results("n", ["Offline maps"]), reply("a", stop: .aborted())])
            #expect(words(stopped[0]).first?.contains("Offline maps") == true)
        }
    }

    @Test("Results stay said while the turn they began has nothing to show yet, and on one line with it")
    func resultsBeforeTheFirstWord() {
        L10n.withLanguage(.en) {
            let live = ChatRow.rows(
                items: [results("n", ["Offline maps", "Fix login"])], draft: [], isGenerating: true,
                isCompacting: false)
            #expect(live.count == 1)
            #expect(words(live[0]).contains { $0.contains("2 tasks reported back") })
            let retrying = ChatRow.rows(
                items: [results("n", ["Offline maps"])], draft: [], isGenerating: true, isCompacting: false,
                retry: RetryStatus(attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "overloaded"))
            #expect(retrying.count == 1)
            #expect(
                words(retrying[0]) == [
                    Facts.line(["Task reported back", L10n.t("process.working")]), "Retrying (1/3)…",
                ])
        }
    }

    @Test("A turn that results began stands as far from the reply before it at work as once it is stored")
    func resultsBeginATurn() {
        let before = [message("u"), reply("a"), results("n", ["Offline maps"])]
        let live = ChatRow.rows(items: before, draft: [], isGenerating: true)
        let stored = ChatRow.rows(items: before + [reply("b")], draft: [], isGenerating: true)
        #expect(live.last?.id == "live-draft" && stored.last?.id == "b")
        #expect(live.last?.gapAbove == stored.last?.gapAbove)
    }

    @Test("A result with a long title keeps its chevron on the line")
    func longResultTitle() throws {
        let title = String(repeating: "Offline maps for the hiking trip ", count: 4)
        let row = rows([results("n", [title], errors: 1)])[0]
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let nodes = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 393, palette: palette, expanded: [])
        ).nodes
        let line = try #require(nodes.compactMap { if case .text(let frame, _) = $0 { frame } else { nil } }.first)
        let chevron = try #require(
            nodes.compactMap { if case .symbol(let frame, _, _, _, _) = $0 { frame } else { nil } }.first)
        #expect(line.maxX <= chevron.minX)
        #expect(chevron.maxX <= 393 - 16)
    }
}
