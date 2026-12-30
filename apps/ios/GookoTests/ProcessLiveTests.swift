import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("The steps of a turn, at work and once it is over")
struct ProcessLiveTests {
    private static let t0: Double = 1_700_000_000_000
    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    private func tool(
        _ id: String, words: String = "运行 slow.sh", running: Bool = true, tail: String? = nil
    ) -> ProcessStep {
        let label = ToolStepLabel(verb: .run, target: "./\(words.dropFirst(3))", activity: .script)
        return .tool(
            id: id, name: "bash", summary: words, isError: false, output: nil, isRunning: running,
            detail: ToolStepDetail(label: label, input: words, tail: tail))
    }

    private func layout(
        _ steps: [ProcessStep], streaming: Bool = true, expanded: Set<String> = [],
        elapsedSec: Int? = nil
    ) -> ChatRowLayout {
        let row = ChatRow(
            id: streaming ? "live-draft" : "turn-1",
            kind: .assistant(
                segments: [.process(id: "p", steps: steps)], toolImages: [], stop: nil,
                files: [:], streaming: streaming),
            gapAbove: 0
        )
        return ChatRowLayoutEngine.layout(
            row,
            context: ChatLayoutContext(
                width: 393, palette: palette, expanded: expanded, elapsedSec: elapsedSec))
    }

    private func texts(_ layout: ChatRowLayout) -> [String] {
        layout.nodes.compactMap { if case .text(_, let text) = $0 { text.attributed.string } else { nil } }
    }

    @Test("A thought's line is its heading, else its first sentence, without Markdown")
    func thoughtLineHeadingOrSentence() {
        #expect(ProcessLive.thoughtLine("**Checking the layout**\nThe rows") == "Checking the layout")
        #expect(ProcessLive.thoughtLine("Run the `tests` next. Then lint.") == "Run the tests next.")
        #expect(ProcessLive.thoughtLine("先跑测试。再看结果") == "先跑测试。")
        #expect(ProcessLive.thoughtLine(String(repeating: "a", count: 100)).count == 80)
        #expect(ProcessLive.thoughtLine("  ") == "")
    }

    @Test("At work, one line under the head says the step it is on, and the block is as high whatever that is")
    func oneLineAtWork() {
        L10n.withLanguage(.zhHans) {
            let ran = tool("a", words: "运行 a.sh", running: false)
            let next = tool("b", words: "运行 b.sh", tail: "line 3")
            let long = "**Plan the run**\n" + String(repeating: "Start with the build. ", count: 8)
            let thought = ProcessStep.thinking(id: "th", text: long)
            let said = ProcessStep.narration(id: "n", text: String(repeating: "先看看日志再说。", count: 20))
            let states: [(steps: [ProcessStep], line: [String])] = [
                ([.thinking(id: "th", text: "Half typed")], ["思考中…"]),
                ([thought], ["Plan the run"]),
                ([thought, next], ["正在运行 ./b.sh"]),
                ([ran, next], ["正在运行 ./b.sh", "第 2 步"]),
                ([ran, tool("b", words: "运行 b.sh", running: false)], ["运行 ./b.sh", "第 2 步"]),
                ([ran, next, thought], ["Plan the run"]),
                ([ran, said], ["运行 ./a.sh"]),
                ([.narration(id: "n", text: "先看看。\n再说。")], ["先看看。"]),
                ([ran, said, next], ["正在运行 ./b.sh"]),
            ]
            let heights = states.map { state in
                let drawn = layout(state.steps, elapsedSec: 3)
                #expect(texts(drawn) == ["处理中 3 秒"] + state.line)
                return drawn.height
            }
            #expect(Set(heights).count == 1)
            // A tap on the head brings all of it.
            let all = texts(layout([ran, said, next], expanded: ["proc:p"], elapsedSec: 3))
            #expect(all.first == "处理中 3 秒" && all.contains("运行 ./a.sh") && all.contains("正在运行 ./b.sh"))
            #expect(all.contains { $0.hasPrefix("先看看日志再说。") })
        }
    }

    @Test("With a compaction under the turn it does not say that it thinks")
    func thinkingYieldsToIndicator() {
        let item = DisplayItem.assistant(
            id: "t",
            segments: [
                .process(
                    id: "p",
                    steps: [tool("a", running: false), .thinking(id: "th", text: "**Plan the run**\nStart.")])
            ],
            toolImages: [], stop: nil, files: [:], durationMs: nil)
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: [])
        let working = ChatRow.rows(items: [item], draft: [], isGenerating: true)
        #expect(texts(ChatRowLayoutEngine.layout(working[0], context: context)).contains("Plan the run"))
        let compacting = ChatRow.rows(items: [item], draft: [], isGenerating: true, isCompacting: true)
        #expect(!texts(ChatRowLayoutEngine.layout(compacting[0], context: context)).contains("Plan the run"))
        // Nothing else to say: the line stays, or the list would move.
        let thinking = DisplayItem.assistant(
            id: "t", segments: [.process(id: "p", steps: [.thinking(id: "th", text: "**Plan the run**\nStart.")])],
            toolImages: [], stop: nil, files: [:], durationMs: nil)
        let heights = [false, true].map { isCompacting in
            let rows = ChatRow.rows(items: [thinking], draft: [], isGenerating: true, isCompacting: isCompacting)
            return ChatRowLayoutEngine.layout(rows[0], context: context).height
        }
        #expect(heights[0] == heights[1])
    }

    @Test("Memory organized mid-turn: one working mark, and the line stands where the one of what was done will")
    func organizingHasOneMark() {
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: [])
        func marks(_ rows: [ChatRow]) -> Int {
            rows.flatMap { ChatRowLayoutEngine.layout($0, context: context).nodes }
                .count { if case .spinner = $0 { true } else { false } }
        }
        let steps = TurnSegment.process(id: "p", steps: [tool("a", running: false)])
        let words = TurnSegment.text(id: "w", markdown: "Done with that.")
        let asked = DisplayItem.user(id: "u", text: "Go on", files: [], answers: [], sender: nil)
        func turn(_ segments: [TurnSegment]) -> DisplayItem {
            .assistant(id: "t", segments: segments, toolImages: [], stop: nil, files: [:], durationMs: nil)
        }
        for items in [[asked, turn([steps])], [asked, turn([steps, words])], [asked]] {
            let organizing = ChatRow.rows(items: items, draft: [], isGenerating: true, isCompacting: true)
            #expect(organizing.last?.id == "live-compacting")
            #expect(marks(organizing) == 1)
            // A message waiting below keeps its distance too.
            let steer = SendingMessage(key: "k1", mode: "steer", text: "In blue", files: [])
            let gaps = [(items, true), (items + [.compaction(id: "c", summary: "Before.")], false)].map {
                ChatRow.rows(items: $0.0, draft: [], isGenerating: true, isCompacting: $0.1, steers: [steer])
                    .first { $0.id == "sending-k1" }?.gapAbove
            }
            #expect(gaps[0] != nil && gaps[0] == gaps[1])
            let done = ChatRow.rows(
                items: items + [.compaction(id: "c", summary: "Before.")], draft: [], isGenerating: false)
            #expect(organizing.last?.gapAbove == done.last?.gapAbove)
            let heights = [organizing, done].map { rows in
                rows.last.map { ChatRowLayoutEngine.layout($0, context: context).height }
            }
            #expect(heights[0] == heights[1])
        }
    }

    @Test("A turn that stopped says the call that was broken off, else the last")
    func stoppedTurnSaysWhere() {
        func stopped(_ steps: [ProcessStep]) -> [String] {
            var row = ChatRow(
                id: "turn",
                kind: .assistant(
                    segments: [.process(id: "p", steps: steps)], toolImages: [], stop: .aborted(), files: [:],
                    streaming: false), gapAbove: 0)
            row.isLatestTurn = true
            return texts(
                ChatRowLayoutEngine.layout(row, context: ChatLayoutContext(width: 393, palette: palette, expanded: [])))
        }
        let label = ToolStepLabel(verb: .run, target: "./b.sh")
        let broken = ProcessStep.tool(
            id: "b", name: "bash", summary: "", isError: false, output: nil, isRunning: false,
            detail: ToolStepDetail(label: label, input: "b", interrupted: true))
        let first = tool("a", words: "运行 a.sh", running: false)
        let last = tool("c", words: "运行 c.sh", running: false)
        #expect(stopped([first, broken, last]).contains { $0.contains("b.sh") })
        #expect(stopped([first, last]).contains { $0.contains("c.sh") })
    }

    @Test("A stopped turn of several rounds keeps its pictures for when it is opened")
    func stoppedTurnHoldsPictures() {
        let shot = AssistantToolImage(
            id: "i", name: "a.png",
            file: FileObject(id: "f", name: "a.png", mediaType: "image/png", size: 1, sourcePath: "/tmp/a.png"),
            source: "path", callId: "a")
        var row = ChatRow(
            id: "turn",
            kind: .assistant(
                segments: [.process(id: "p", steps: [tool("a", running: false), tool("b", running: false)])],
                toolImages: [shot], stop: .aborted(), files: [:], streaming: false, folded: true), gapAbove: 0)
        row.isLatestTurn = true
        func pictures(_ expanded: Set<String>) -> Int {
            ChatRowLayoutEngine.layout(
                row, context: ChatLayoutContext(width: 393, palette: palette, expanded: expanded)
            ).nodes.count { if case .image = $0 { true } else { false } }
        }
        #expect(pictures([]) == 0)
        #expect(pictures(["proc:p"]) == 1)
    }

    @Test("Between two rows a head still takes a finger, and a link over its reach is the link's")
    @MainActor
    func reachOutsideRow() throws {
        @MainActor
        final class Host: ChatRowHost {
            func perform(_ action: ChatAction, rowId: String) {}
            func openImage(_ source: ChatImageSource, from sourceView: ChatImageNodeView) {}
            func openLink(_ url: URL, rowId: String?) {}
            func imageLoaded(_ size: CGSize, for source: ChatImageSource) {}
            func scrolledSideways(_ row: ChatRowView) {}
            let appState = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        }
        let host = Host()
        let row = ChatRow(
            id: "turn",
            kind: .assistant(
                segments: [
                    .process(
                        id: "p",
                        steps: [
                            tool("a", running: false),
                            .narration(id: "n", text: "[a long enough link](https://example.com)"),
                        ])
                ], toolImages: [], stop: nil, files: [:], streaming: false), gapAbove: 0)
        let drawn = ChatRowLayoutEngine.layout(
            row, context: ChatLayoutContext(width: 393, palette: palette, expanded: ["proc:p"]))
        let cell = ChatRowCell(frame: CGRect(x: 0, y: 0, width: 393, height: drawn.height))
        cell.apply(drawn, rowId: "turn", host: host)
        cell.layoutIfNeeded()
        #expect(cell.hitTest(CGPoint(x: 100, y: -6), with: nil) is ChatTapView)
        #expect(cell.hitTest(CGPoint(x: 100, y: -20), with: nil) == nil)
        let link = try #require(
            drawn.nodes.compactMap { node -> CGRect? in
                if case .text(let frame, let text) = node, text.attributed.string.contains("link") {
                    frame
                } else {
                    nil
                }
            }.first)
        let steps = try #require(
            drawn.nodes.compactMap { if case .tap(let frame, .openSteps) = $0 { frame } else { nil } }.first)
        let both = CGPoint(x: link.minX + 40, y: steps.maxY - 1)
        #expect(both.y > link.minY)
        #expect(cell.hitTest(both, with: nil) is ChatTextView)
    }

    @Test("A finger has 44 for the head and for each line of steps, and none of them takes another's touch")
    func roomForAFinger() {
        let steps: [ProcessStep] = [
            tool("a", running: false), tool("b", running: false), .narration(id: "n", text: "好。"),
            tool("c", running: false), .narration(id: "m", text: "再看一眼。"), tool("d", running: false),
        ]
        let sizes: [UIContentSizeCategory] = [.extraSmall, .large, .accessibilityExtraExtraExtraLarge]
        for size in sizes {
            let traits = UITraitCollection(preferredContentSizeCategory: size)
            // Also below something else, where the head has room above it.
            let segments: [[TurnSegment]] = [
                [.process(id: "p", steps: steps)],
                [.text(id: "t", markdown: "先看日志。"), .process(id: "p", steps: steps)],
            ]
            for segments in segments {
                let row = ChatRow(
                    id: "turn",
                    kind: .assistant(segments: segments, toolImages: [], stop: nil, files: [:], streaming: false),
                    gapAbove: 0
                )
                let drawn = ChatRowLayoutEngine.layout(
                    row, context: ChatLayoutContext(width: 393, palette: .resolve(traits), expanded: ["proc:p"]))
                let taps = drawn.nodes.compactMap { if case .tap(let frame, _) = $0 { frame } else { nil } }
                #expect(taps.count == 4)
                #expect(taps.allSatisfy { $0.height >= 44 && $0.minY >= -17 && $0.maxY <= drawn.height + 11 })
                for (above, below) in zip(taps, taps.dropFirst()) { #expect(above.maxY <= below.minY) }
            }
        }
    }

    @Test("The chevron after a head and a step, and the mark of a turn at work, grow with the words")
    func marksGrowWithWords() {
        func marks(_ size: UIContentSizeCategory) -> (chevrons: [CGRect], mark: CGFloat, right: CGFloat) {
            let palette = ChatPalette.resolve(UITraitCollection(preferredContentSizeCategory: size))
            let row = ChatRow(
                id: "turn",
                kind: .assistant(
                    segments: [
                        .process(
                            id: "p", steps: [tool("a", words: String(repeating: "long ", count: 40), running: true)])
                    ], toolImages: [], stop: nil, files: [:], streaming: true), gapAbove: 0)
            let nodes = ChatRowLayoutEngine.layout(
                row, context: ChatLayoutContext(width: 393, palette: palette, expanded: ["proc:p"])
            ).nodes
            return (
                nodes.compactMap { if case .symbol(let frame, _, _, _, _) = $0 { frame } else { nil } },
                nodes.compactMap { if case .spinner(let frame) = $0 { frame.width } else { nil } }.first ?? 0,
                nodes.compactMap { if case .tap(let frame, _) = $0 { frame.maxX } else { nil } }.max() ?? 0
            )
        }
        let usual = marks(.large)
        let large = marks(.extraExtraExtraLarge)
        #expect(usual.chevrons.map(\.width) == [12, 12] && usual.mark == 16)
        #expect(large.chevrons.count == 2 && large.chevrons.allSatisfy { $0.width >= 16 } && large.mark >= 21)
        // Words that fill the line leave it its room.
        #expect(large.chevrons.allSatisfy { $0.maxX <= large.right + 0.5 })
    }

    @Test("Of a step whose words do not fit, the number of steps and a stop are still said whole")
    func countStaysWhole() {
        L10n.withLanguage(.zhHans) {
            let long = "运行 " + String(repeating: "x", count: 50)
            let label = ToolStepLabel(verb: .run, target: "./stopped" + String(repeating: "y", count: 50))
            let stopped = ProcessStep.tool(
                id: "b", name: "bash", summary: "", isError: false, output: nil, isRunning: false,
                detail: ToolStepDetail(label: label, input: long, interrupted: true))
            let drawn = layout(
                [tool("a", words: long, running: false), stopped], streaming: false, expanded: ["proc:p"])
            let line = drawn.nodes.compactMap { node -> (CGRect, String)? in
                if case .text(let frame, let text) = node { (frame, text.attributed.string) } else { nil }
            }.dropFirst()
            #expect(line.map(\.1).last == "等 2 步  已中断")
            #expect(line.first?.1.hasPrefix("运行 ./stopped") == true)
            #expect((line.first?.0.maxX ?? .infinity) <= (line.last?.0.minX ?? 0))
            #expect((line.last?.0.maxX ?? .infinity) <= 393 - ChatMetrics.sideInset - 16)
        }
    }

    @Test(
        "A running turn's stored tool calls are not cut: they run where they were stored, and no interrupted line shows"
    )
    func liveTurnIsNotCut() {
        let label = ToolStepLabel(verb: .run, target: "./a.sh", activity: .script)
        func stored(_ id: String) -> ProcessStep {
            .tool(
                id: id, name: "bash", summary: "运行 \(id).sh", isError: false, output: nil, isRunning: false,
                detail: ToolStepDetail(label: label, input: "", unanswered: true))
        }
        let item = DisplayItem.assistant(
            id: "t", segments: [.process(id: "p", steps: [stored("b"), stored("a")])], toolImages: [],
            stop: nil, files: [:], durationMs: nil)
        let draft: [TurnSegment] = [.process(id: "draft-proc-tools", steps: [tool("draft-tool-a", words: "运行 a.sh")])]
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: ["proc:p"])
        let cut = L10n.t("chat.row.cut")
        let interrupted = L10n.t("process.stepInterrupted")

        let live = ChatRow.rows(items: [item], draft: draft, isGenerating: true)
        let liveTexts = texts(ChatRowLayoutEngine.layout(live[0], context: context))
        #expect(!liveTexts.contains { $0.contains(cut) || $0.contains(interrupted) })
        // The call the draft runs is drawn once, in its stored place; the one not started yet is running too (Desktop).
        #expect(live.map(\.id) == ["t"])
        guard case .assistant(let segments, _, _, _, _, _, _, _) = live[0].kind,
            case .process(_, let steps) = segments.first
        else {
            Issue.record("stored row lost its process")
            return
        }
        #expect(steps.map(\.id) == ["b", "a"])
        #expect(steps.allSatisfy { if case .tool(_, _, _, _, _, true, _) = $0 { true } else { false } })

        // Once the turn has ended, a call still without its result was cut.
        let ended = ChatRow.rows(items: [item], draft: [], isGenerating: false)
        #expect(texts(ChatRowLayoutEngine.layout(ended[0], context: context)).contains { $0.contains(cut) })
    }

    @Test("Multi-segment streaming turn spins and shows elapsed time only on its trailing process segment")
    func multiSegmentStreamingOnlySpinsTail() {
        L10n.withLanguage(.zhHans) {
            let label = ToolStepLabel(verb: .run, target: "echo hi", activity: .command)
            let doneTool = ProcessStep.tool(
                id: "t1", name: "bash", summary: "运行 echo hi", isError: false, output: "hi", isRunning: false,
                detail: ToolStepDetail(label: label, input: "echo hi"))
            let liveTool = ProcessStep.tool(
                id: "t2", name: "bash", summary: "运行 tests", isError: false, output: nil, isRunning: true,
                detail: ToolStepDetail(label: label, input: "pnpm test"))
            let row = ChatRow(
                id: "a-multi",
                kind: .assistant(
                    segments: [
                        .process(id: "p1", steps: [doneTool]),
                        .text(id: "txt1", markdown: "First patch done."),
                        .process(id: "p2", steps: [liveTool]),
                    ],
                    toolImages: [],
                    stop: nil,
                    files: [:],
                    streaming: true
                ),
                gapAbove: 0
            )
            let ctx = ChatLayoutContext(width: 393, palette: palette, expanded: [], elapsedSec: 125)
            let drawn = ChatRowLayoutEngine.layout(row, context: ctx)
            let workingCount = texts(drawn).filter { $0.contains("处理中 2 分 5 秒") }.count
            let spinnerCount = drawn.nodes.filter { if case .spinner = $0 { true } else { false } }.count
            #expect(workingCount == 1)
            #expect(spinnerCount == 1)
            #expect(texts(drawn).contains("使用了 1 个工具"))
        }
    }

    @Test(
        "NestedToolCall preserves unfinished status and incomplete trace flag, and length stop shows truncation notice")
    func nestedTraceAndTruncatedTurn() throws {
        try L10n.withLanguage(.zhHans) {
            let trace = try JSONDecoder().decode(
                ProjectedNestedCalls.self,
                from: Data(
                    """
                    {
                      "complete": false,
                      "calls": [
                        { "id": "n1", "name": "read", "status": "ok", "summary": "a.ts" },
                        { "id": "n2", "name": "bash", "status": "unfinished", "summary": "npm test" }
                      ]
                    }
                    """.utf8))
            let calls = trace.calls.map(NestedToolCall.init(from:))
            #expect(trace.complete == false)
            #expect(calls.count == 2)
            #expect(calls[0].status == .ok)
            #expect(calls[1].status == .unfinished)

            let truncatedEntry = ProjectedEntry.assistant(
                ProjectedAssistantEntry(
                    seq: 1,
                    id: "m-len",
                    parts: [.text(text: "半句话")],
                    stop: .length
                ))
            let built = MessageParser.buildDisplayItems(from: [truncatedEntry])
            let rows = ChatRow.rows(items: built, draft: [], isGenerating: false)
            #expect(rows.count == 1)
            if case .assistant(_, _, let stop, _, _, _, _, _) = rows[0].kind {
                #expect(stop == .length)
            } else {
                Issue.record("Expected assistant row")
            }
            let drawn = ChatRowLayoutEngine.layout(
                rows[0], context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
            #expect(texts(drawn).contains(L10n.t("chat.row.truncatedResume")))

            // A later entry with normal stop clears an earlier length stop in the same turn.
            let recoveredEntries = [
                truncatedEntry,
                ProjectedEntry.assistant(
                    ProjectedAssistantEntry(
                        seq: 2,
                        id: "m-ok",
                        parts: [.text(text: "接上写完了")],
                        stop: nil
                    )),
            ]
            let recovered = ChatRow.rows(
                items: MessageParser.buildDisplayItems(from: recoveredEntries), draft: [], isGenerating: false)
            #expect(recovered.count == 1)
            if case .assistant(_, _, let stop, _, _, _, _, _) = recovered[0].kind {
                #expect(stop == nil)
            } else {
                Issue.record("Expected recovered assistant row")
            }

            // ProjectedNestedCall falls back to "(N B)" when summary is omitted and argumentsBytes is set.
            let fallbackTrace = try JSONDecoder().decode(
                ProjectedNestedCalls.self,
                from: Data(
                    """
                    {
                      "complete": true,
                      "calls": [
                        { "id": "n3", "name": "bash", "status": "ok", "summary": "cmd: ls" },
                        { "id": "n4", "name": "read", "status": "ok", "argumentsBytes": 42 }
                      ]
                    }
                    """.utf8))
            let fallbackCalls = fallbackTrace.calls.map(NestedToolCall.init(from:))
            #expect(fallbackCalls.count == 2)
            #expect(fallbackCalls[0].summary?.contains("ls") == true)
            #expect(fallbackCalls[1].summary == "(42 B)")
        }
    }

    @Test("Streaming prose does not tick")
    func proseDoesNotTick() {
        let label = ToolStepLabel(verb: .run, target: "echo hi", activity: .command)
        let doneTool = ProcessStep.tool(
            id: "t1", name: "bash", summary: "运行 echo hi", isError: false, output: "hi", isRunning: false,
            detail: ToolStepDetail(label: label, input: "echo hi"))

        // Streaming prose after a process segment should not trigger 1Hz live-working relayouts.
        let streamingProse = ChatRow(
            id: "a-prose",
            kind: .assistant(
                segments: [.process(id: "p1", steps: [doneTool]), .text(id: "txt", markdown: "Writing reply...")],
                toolImages: [],
                stop: nil,
                files: [:],
                streaming: true
            ),
            gapAbove: 0
        )
        #expect(streamingProse.isLiveWorking == false)
    }

    @Test("A failed step looks like any other step: no word after it, and the usual gray")
    func failedStepIsQuiet() {
        let label = ToolStepLabel(verb: .run, target: "./x.sh", activity: .script)
        let failed = ProcessStep.tool(
            id: "f", name: "bash", summary: "运行 x.sh", isError: true, output: "timeout", isRunning: false,
            detail: ToolStepDetail(label: label, input: ""))
        let drawn = layout([failed], streaming: false, expanded: ["proc:p"])
        let words = label.text(running: false)
        let line = drawn.nodes.compactMap { node -> NSAttributedString? in
            if case .text(_, let text) = node, text.attributed.string.hasPrefix(words) { return text.attributed }
            return nil
        }.first
        #expect(line?.string == words)
        if let line, let color = line.attribute(.ctForegroundColor, at: 0, effectiveRange: nil) {
            #expect((color as! CGColor) == palette.secondaryLabel)
        }
    }

    @Test("A thought row draws its inline Markdown instead of showing the markers")
    func thoughtRowsRenderInlineMarkdown() {
        let font = ChatMetrics.footnote
        let attr = ChatMarkdown.thought(
            "**Inspect disclosure**\nCheck *each* row and `open` it.", font: font, color: palette.secondaryLabel)
        #expect(attr.string == "Inspect disclosure\nCheck each row and open it.")
        func fontAt(_ word: String) -> UIFont? {
            attr.attribute(.font, at: (attr.string as NSString).range(of: word).location, effectiveRange: nil)
                as? UIFont
        }
        #expect(fontAt("Inspect")?.fontDescriptor.symbolicTraits.contains(.traitBold) == true)
        #expect(fontAt("Check")?.fontDescriptor.symbolicTraits.contains(.traitBold) == false)
        #expect(fontAt("each")?.fontDescriptor.symbolicTraits.contains(.traitItalic) == true)
        #expect(fontAt("open")?.fontDescriptor.symbolicTraits.contains(.traitMonoSpace) == true)
        // Half-written while it streams: the marker waiting for its other half is not shown.
        #expect(ChatMarkdown.thought("**Insp", font: font, color: palette.secondaryLabel).string == "Insp")
        #expect(
            ChatMarkdown.thought("**Plan**\nRun `pnpm ver", font: font, color: palette.secondaryLabel).string
                == "Plan\nRun pnpm ver")
        #expect(
            ChatMarkdown.thought("Compute x ** 2 here", font: font, color: palette.secondaryLabel).string
                == "Compute x ** 2 here")
        // A live row's tail is cut from what is drawn, so no half marker is left at the cut.
        let long = "**Plan**\n" + String(repeating: "Read the **build** log. ", count: 8)
        let tail = ChatMarkdown.thought(long, font: font, color: palette.secondaryLabel, tail: 90)
        #expect(
            tail.string.hasPrefix("…") && tail.length == 91 && !tail.string.contains("*") && !tail.string.contains("\n")
        )
        // A stored thought with no call after it shows its one-line summary; its sheet has the rest.
        let collapsedThought = layout(
            [.thinking(id: "th", text: "**Inspect disclosure**\nOpen the `row`.")], streaming: false,
            expanded: ["proc:p"])
        #expect(texts(collapsedThought).contains("Inspect disclosure"))
        #expect(!texts(collapsedThought).contains("Inspect disclosure\nOpen the row."))
        let live = layout([.thinking(id: "th", text: long), tool("a")])
        #expect(!texts(live).contains { $0.contains("*") })
        #expect(ProcessLive.thoughtLine("**Inspect `disclosure`**\nOpen the row.") == "Inspect disclosure")
        #expect(ProcessLive.thoughtLine("Still typing", whole: true) == "")
    }

    @Test("Live working header counts elapsed seconds cleanly and folds adjacent thoughts into the following tool")
    func liveElapsedAndFoldThoughts() {
        let folded = ProcessLive.foldThoughts([
            .thinking(id: "t1", text: "First thought"),
            .thinking(id: "t2", text: "Second thought"),
            tool("a", running: false),
            .thinking(id: "t3", text: "Trailing thought"),
        ])
        #expect(folded.count == 2)
        if case .tool(_, _, _, _, _, _, let detail) = folded[0] {
            #expect(detail?.thought == "First thought\n\nSecond thought")
        } else {
            Issue.record("Expected folded tool step first")
        }
        if case .thinking(_, let text) = folded[1] {
            #expect(text == "Trailing thought")
        } else {
            Issue.record("Expected trailing standalone thought")
        }

        L10n.withLanguage(.zhHans) {
            let live = layout([tool("a", words: "运行 a.sh")], streaming: true, elapsedSec: 12)
            #expect(texts(live).contains("处理中 12 秒"))
        }
        L10n.withLanguage(.en) {
            let live = layout([tool("a", words: "运行 a.sh")], streaming: true, elapsedSec: 12)
            #expect(texts(live).contains("Working 12s"))
        }
    }

    @Test("The next step is the one the server puts forward, sent in its words; the app's own controls are not offered")
    func sessionNextAction() throws {
        let conv = ConversationInfo(
            id: "s1", kind: "session", title: "Fix CI", cwd: "/tmp/wt", project: "p1", branch: "feat/x",
            origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0,
            extraDirs: [], workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 0,
            preview: nil, lastClientDeviceId: nil, pr: nil
        )
        func step(_ kind: String, _ prompt: String? = nil) -> JSONValue {
            .object(prompt.map { ["kind": .string(kind), "prompt": .string($0)] } ?? ["kind": .string(kind)])
        }
        let steps = JSONValue.array([
            step("resolve_conflicts", "Resolve them."), step("fix_ci", "Fix it."), step("merge"),
            step("later_step", "Do it."),
        ])
        func resolve(_ next: String?) -> SessionNextAction? {
            SessionNextAction.resolve(
                conversation: conv,
                info: .object(next.map { ["steps": steps, "next": .string($0)] } ?? ["steps": steps]))
        }
        L10n.withLanguage(.en) {
            // Not the first of them, unless the server says so.
            #expect(resolve("fix_ci")?.title == "Fix CI")
            #expect(resolve("fix_ci")?.prompt == "Fix it.")
            #expect(resolve(nil) == nil)
            // Merging has its own buttons; a step from a newer server has no name here.
            #expect(resolve("merge") == nil)
            #expect(resolve("later_step") == nil)
        }
    }

    @Test("A running tool's row says it is running; finished, it says what was done")
    func toolWordsFollowRunning() {
        L10n.withLanguage(.zhHans) {
            let label = ToolStepLabel(verb: .run, target: "./build-a.sh", activity: .script)
            #expect(label.text(running: true) == "正在运行 ./build-a.sh")
            #expect(label.text(running: false) == "运行 ./build-a.sh")
            #expect(label.text == "运行 ./build-a.sh")
            #expect(ToolStepLabel.text(verb: .read, target: "a.log", running: true) == "正在读取 a.log")
            #expect(ToolStepLabel.text(verb: .say, target: "Build the app", running: true) == "Build the app")
            let draft = LiveDraft(parts: [
                DraftPart(
                    callId: "c1",
                    tool: DraftTool(
                        name: "bash", args: .object(["command": .string("./build-a.sh")]), step: label,
                        startedAt: Self.t0))
            ])
            guard case .process(_, let steps) = MessageParser.buildDraftSegments(from: draft).first,
                case .tool(_, _, let summary, _, _, true, _) = steps.first
            else {
                Issue.record("no running tool step")
                return
            }
            #expect(summary == "正在运行 ./build-a.sh")
        }
    }

    @Test("A draft tool carries what it last printed into its step")
    func draftToolKeepsTail() throws {
        let draft = LiveDraft(parts: [
            DraftPart(
                callId: "c1",
                tool: DraftTool(
                    name: "bash", args: nil, step: ToolStepLabel(verb: .run, activity: .command), startedAt: Self.t0,
                    tail: "line 1"))
        ])
        let segments = MessageParser.buildDraftSegments(from: draft)
        guard case .process(_, let steps) = try #require(segments.first) else {
            Issue.record("expected a process segment")
            return
        }
        guard case .tool(_, _, _, _, _, let isRunning, let detail) = try #require(steps.first) else {
            Issue.record("expected a call")
            return
        }
        #expect(isRunning && detail?.tail == "line 1")
    }
}
