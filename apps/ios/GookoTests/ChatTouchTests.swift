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
            case .tap(let frame, _, _): frame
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

    /// A finger at a place on the screen.
    private final class Finger: UITouch {
        var at: CGPoint
        init(at: CGPoint) {
            self.at = at
            super.init()
        }
        override func location(in view: UIView?) -> CGPoint { view?.convert(at, from: nil) ?? at }
    }

    /// The words, icons and grounds of a row.
    private func pieces(_ row: ChatRowView) -> [UIView] { row.subviews.flatMap { $0.subviews } }

    /// Those that are fainter than they are drawn.
    private func dimmed(_ row: ChatRowView) -> [CGRect] {
        pieces(row).filter { !$0.isHidden && $0.alpha < 1 }.map { $0.frame }
    }

    @Test("A finger on a file, a line of steps, a head, a quote or Expand dims what shows of it, and nothing else")
    func dimsUnderAFinger() throws {
        let call = ProcessStep.tool(
            id: "1", name: "bash", summary: "make", isError: false, output: "ok", isRunning: false,
            detail: ToolStepDetail(label: ToolStepLabel(verb: .run, target: "make", activity: .command), input: "make"))
        let message = ChatRow(
            id: "u",
            kind: .user(
                text: (1...30).map { "Line \($0)" }.joined(separator: "\n"),
                files: [file("a", "plan.pdf"), file("b", "budget.pdf")], answers: [],
                quote: MessageQuote(text: "Ship it?", seq: 4)), gapAbove: 0)
        let turn = ChatRow(
            id: "t",
            kind: .assistant(
                segments: [
                    .process(id: "p", steps: [call]), .text(id: "x", markdown: "First."),
                    .process(id: "q", steps: [call]),
                    .text(id: "y", markdown: "Done."),
                ], toolImages: [], stop: .error(message: "Overloaded", raw: "529 overloaded"), files: [:],
                streaming: false), gapAbove: 0)
        let results = ChatRow(
            id: "r",
            kind: .runResultCards(
                cards: [card("a"), card("b", .error)], closed: closed([card("a"), card("b", .error)])),
            gapAbove: 0)
        let host = Host()
        let cases: [(ChatRow, Set<String>)] = [
            (message, []), (message, ["user:u"]), (turn, ["proc:p", "err:t"]), (results, ["notice:r"]),
        ]
        var seen = 0
        for size in Self.sizes {
            for (row, expanded) in cases {
                let drawn = layout(row, size, expanded: expanded)
                let view = ChatRowView(frame: CGRect(x: 0, y: 0, width: 393, height: drawn.height))
                view.apply(drawn, rowId: row.id, host: host)
                let before = pieces(view).map { $0.frame }
                // What stands in the row, by the frames it is drawn in.
                let parts: [CGRect] = drawn.nodes.compactMap {
                    switch $0 {
                    case .fill(let frame, _, _, _), .text(let frame, _), .symbol(let frame, _, _, _, _),
                        .fileMark(let frame, _):
                        frame
                    default: nil
                    }
                }
                for case .tap(let area, let action, let shown) in drawn.nodes {
                    seen += 1
                    #expect(area.insetBy(dx: -0.01, dy: -4).contains(shown), "\(action)")
                    let tap = try #require(view.reach(at: CGPoint(x: area.midX, y: area.midY)) as? ChatTapView)
                    let finger = Finger(at: CGPoint(x: area.midX, y: area.midY))
                    tap.touchesBegan([finger], with: nil)
                    // Its words and its icon, whole; nothing that stands beside, above or below them.
                    let its = parts.filter { shown.contains(CGPoint(x: $0.midX, y: $0.midY)) && $0.height < 60 }
                    #expect(its.count >= 2, "\(action)")
                    #expect(
                        Set(dimmed(view).map { "\($0.integral)" }) == Set(its.map { "\($0.integral)" }), "\(action)")
                    #expect(pieces(view).map { $0.frame } == before)

                    // It begins to move away, as a scroll does.
                    finger.at.y += 11
                    tap.touchesMoved([finger], with: nil)
                    #expect(dimmed(view).isEmpty, "\(action)")
                    tap.touchesEnded([finger], with: nil)

                    // The list scrolls and takes the finger.
                    tap.touchesBegan([finger], with: nil)
                    #expect(!dimmed(view).isEmpty)
                    tap.touchesCancelled([finger], with: nil)
                    #expect(dimmed(view).isEmpty)
                }
            }
        }
        #expect(seen >= 3 * 10)
    }

    @Test("A row that changes under the finger stays dim, and one its view is used for next does not")
    func dimsWhileTheRowChanges() throws {
        func quoting(_ words: String) -> ChatRow {
            ChatRow(
                id: "u",
                kind: .user(text: "Yes", files: [], answers: [], quote: MessageQuote(text: words, seq: 4)), gapAbove: 0)
        }
        let host = Host()
        let view = ChatRowView(frame: CGRect(x: 0, y: 0, width: 393, height: 200))
        let first = layout(quoting("Ship it?"), .large)
        view.apply(first, rowId: "u", host: host)
        guard case .tap(let area, _, _)? = first.nodes.first(where: { if case .tap = $0 { true } else { false } })
        else {
            return #expect(Bool(false))
        }
        let finger = Finger(at: CGPoint(x: area.midX, y: area.midY))
        let tap = try #require(view.reach(at: finger.at) as? ChatTapView)
        tap.touchesBegan([finger], with: nil)
        #expect(dimmed(view).count == 2)
        view.apply(layout(quoting("Ship it today, or not?"), .large), rowId: "u", host: host)
        #expect(dimmed(view).count == 2)
        view.apply(layout(quoting("Another"), .large), rowId: "v", host: host)
        #expect(dimmed(view).isEmpty)
        tap.touchesEnded([finger], with: nil)
        #expect(dimmed(view).isEmpty)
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
