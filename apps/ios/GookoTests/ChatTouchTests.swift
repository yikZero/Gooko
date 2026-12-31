import Foundation
import Testing
import UIKit
@testable import Gooko

/// What a finger hits in a row is 44 high or more, however low it is drawn, and never two things at once.
@MainActor
@Suite("Room for a finger in a chat")
struct ChatTouchTests {
    nonisolated static let sizes: [UIContentSizeCategory] = [.extraSmall, .large, .extraExtraExtraLarge]

    private func file(_ id: String, _ name: String) -> FileObject {
        FileObject(id: id, name: name, mediaType: "application/pdf", size: 10)
    }

    private func layout(_ row: ChatRow, _ size: UIContentSizeCategory, expanded: Set<String> = []) -> ChatRowLayout {
        ChatRowLayoutEngine.layout(
            row,
            context: ChatLayoutContext(
                width: 393, palette: .resolve(UITraitCollection(preferredContentSizeCategory: size)), expanded: expanded
            ))
    }

    private func targets(_ layout: ChatRowLayout) -> [CGRect] {
        layout.nodes.compactMap {
            switch $0 {
            case .tap(let frame, _): frame
            case .button(let frame, _, _, _): frame.reach()
            default: nil
            }
        }
    }

    private func check(_ layout: ChatRowLayout, count: Int, _ size: UIContentSizeCategory) {
        let all = targets(layout)
        #expect(all.count == count)
        #expect(all.allSatisfy { $0.height >= 44 }, "\(size.rawValue): \(all.map(\.height))")
        for (index, one) in all.enumerated() {
            for other in all.dropFirst(index + 1) {
                let shared = one.intersection(other)
                #expect(shared.isNull || shared.width < 0.5 || shared.height < 0.5, "\(one) and \(other)")
            }
        }
    }

    private func card(
        _ id: String, _ state: RunResultCardItem.State = .done, reply: String = "Four pictures.", open: Bool = false
    ) -> RunResultCardItem {
        RunResultCardItem(
            conversationId: id, title: "Offline maps", state: state, reply: reply, at: 1, isExpanded: open,
            preview: "Four pictures.")
    }

    private func closed(_ cards: [RunResultCardItem]) -> SystemTriggerItem {
        SystemTriggerItem(
            id: "r", line: .results(ofTasks: true, count: cards.count, name: "Offline maps", errors: 0, stopped: 0),
            cards: cards, body: "", absorbable: true)
    }

    @Test("Files, a quote, results of runs and quick replies on two lines", arguments: sizes)
    func rows(size: UIContentSizeCategory) {
        let message = ChatRow(
            id: "u",
            kind: .user(
                text: "Yes", files: [file("a", "plan.pdf"), file("b", "budget.pdf")], answers: [],
                quote: MessageQuote(text: "Ship it?", seq: 4)), gapAbove: 0)
        check(layout(message, size), count: 3, size)

        let results = ChatRow(
            id: "r",
            kind: .runResultCards(
                cards: [card("a"), card("b", .error)], closed: closed([card("a"), card("b", .error)])),
            gapAbove: 0)
        check(layout(results, size), count: 1, size)
        // Open, each has the link to its conversation as well.
        check(layout(results, size, expanded: ["notice:r"]), count: 3, size)

        // One that is always open, whose report is two files, and what came besides the cards.
        let files =
            "![a](gooko://fs?kind=file&path=%2FUsers%2Fme%2Fplan.pdf)\n\n![b](gooko://fs?kind=file&path=%2FUsers%2Fme%2Fbudget.pdf)"
        let mixed = ChatRow(
            id: "m",
            kind: .runResultCards(
                cards: [card("a", reply: files), card("b", .asking, reply: files, open: true)],
                closed: closed([card("a", reply: files)]),
                rest: RunResultCardsRest(label: "Two more", body: "Nothing new."), time: "10:00"), gapAbove: 0)
        check(layout(mixed, size, expanded: ["notice:m"]), count: 8, size)

        var turn = ChatRow(
            id: "t",
            kind: .assistant(
                segments: [.text(id: "x", markdown: "Done.")], toolImages: [], stop: nil, files: [:], streaming: false),
            gapAbove: 0)
        turn.quickReplies = DockNext(
            callId: "c", replies: ["Go on with the first of the two", "Stop here and show me what you have"])
        check(layout(turn, size), count: 2, size)
    }

    private final class Host: ChatRowHost {
        func perform(_ action: ChatAction, rowId: String) {}
        func openImage(_ source: ChatImageSource, from sourceView: ChatImageNodeView) {}
        func openLink(_ url: URL, rowId: String?) {}
        func imageLoaded(_ size: CGSize, for source: ChatImageSource) {}
        func scrolledSideways(_ row: ChatRowView) {}
        let appState = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
    }

    @Test("A finger just outside a row still hits the quick reply at its end")
    func reachesOutOfTheRow() throws {
        var turn = ChatRow(
            id: "t",
            kind: .assistant(
                segments: [.text(id: "x", markdown: "Done.")], toolImages: [], stop: nil, files: [:], streaming: false),
            gapAbove: 0)
        turn.quickReplies = DockNext(callId: "c", replies: ["Go on"])
        let drawn = layout(turn, .large)
        let view = ChatRowView(frame: CGRect(x: 0, y: 0, width: 393, height: drawn.height))
        let host = Host()
        view.apply(drawn, rowId: "t", host: host)
        let button = try #require(
            drawn.nodes.compactMap { if case .button(let frame, _, _, _) = $0 { frame } else { nil } }.first)
        #expect(view.reach(at: CGPoint(x: button.midX, y: button.maxY + 5)) is ChatActionButton)
        #expect(view.reach(at: CGPoint(x: button.midX, y: button.maxY + 10)) == nil)
    }

    @Test("The button that copies code reaches below the head, and leaves the code beside it to be scrolled")
    func copiesCode() throws {
        let palette = ChatPalette.resolve(UITraitCollection(preferredContentSizeCategory: .large))
        let node = ChatCodeNode(
            language: "swift", code: "let a = 1",
            text: ChatTextLayout(
                ChatMarkdown.label("let a = 1", font: palette.typography.codeBlock, color: palette.label),
                maxWidth: .greatestFiniteMagnitude, palette: palette), typography: palette.typography)
        let view = ChatCodeView(frame: CGRect(x: 0, y: 0, width: 353, height: 90))
        view.configure(node, sameRow: false, isStreaming: false, visible: nil) { _ in }
        view.layoutIfNeeded()
        #expect(view.hitTest(CGPoint(x: 353 - 40, y: 43), with: nil) is CodeCopyButton)
        #expect(!(view.hitTest(CGPoint(x: 353 - 40, y: 46), with: nil) is CodeCopyButton))
        #expect(!(view.hitTest(CGPoint(x: 200, y: 43), with: nil) is CodeCopyButton))
    }

    @Test("The icon of a quote and of what was answered grow with the words")
    func iconsGrow() {
        func icons(_ size: UIContentSizeCategory) -> [CGFloat] {
            let quote = ChatRow(
                id: "u",
                kind: .user(text: "Yes", files: [], answers: [], quote: MessageQuote(text: "Ship it?", seq: 4)),
                gapAbove: 0)
            return layout(quote, size).nodes.compactMap {
                if case .symbol(let frame, _, _, _, _) = $0 { frame.width } else { nil }
            }
        }
        #expect(icons(.large) == [12])
        #expect(icons(.extraExtraExtraLarge).allSatisfy { $0 >= 15 })
    }
}
