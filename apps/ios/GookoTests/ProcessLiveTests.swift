import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("The steps of a turn, at work and once it is over")
struct ProcessLiveTests {
    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    private func words(_ id: String, _ text: String = "好。") -> TurnSegment { .text(id: id, markdown: text) }
    private func steps(_ id: String, _ steps: ProcessStep...) -> TurnSegment { .process(id: id, steps: steps) }

    private func frames<T>(_ layout: ChatRowLayout, _ of: (ChatNode) -> T?) -> [T] { layout.nodes.compactMap(of) }

    @Test("How long a step took is said from a full second on, and one just under it is not rounded up")
    func stepDurationFromASecond() {
        #expect(ProcessLive.formatStepDuration(0) == nil)
        #expect(ProcessLive.formatStepDuration(999) == nil)
        #expect(ProcessLive.formatStepDuration(1000) == "1.0s")
        L10n.withLanguage(.zhHans) { #expect(ProcessLive.formatStepDuration(72_000) == "1 分 12 秒") }
    }

    @Test("The one line of what it is at is as high whatever that is, and there is one mark that turns")
    func oneLineAtWork() {
        L10n.withLanguage(.zhHans) {
            let ran = [steps("p", .command("a"))]
            let states: [(row: ChatRow, line: String)] = [
                (.turn(ran, live: .at(.thinking(part: nil))), "思考中"),
                (.turn(ran, live: .at(.writing(callId: "b", name: "bash", step: nil))), L10n.t("process.preparing")),
                (.turn(ran, live: .at(.organizing(reason: "threshold"))), "正在整理对话记忆…"),
                (.turn(ran, live: .at(.retrying(attempt: 1, of: 3))), "正在重试（1/3）…"),
                (.turn([steps("p", .command("a"), .command("b", running: true))], live: .working("b")), "b"),
                (
                    .turn(
                        [steps("p", .command(String(repeating: "x", count: 90), running: true))],
                        live: .at(
                            .working(calls: [String(repeating: "x", count: 90)]),
                            runs: [String(repeating: "x", count: 90)])), "x"
                ),
            ]
            let drawn = states.map { state in
                let lines = state.row.lines()
                #expect(lines.count == 2 && lines[0] == "处理中 5 秒" && lines[1].hasPrefix(state.line), "\(lines)")
                return state.row.drawn()
            }
            #expect(Set(drawn.map(\.height)).count == 1)
            for layout in drawn {
                #expect(frames(layout) { if case .spinner = $0 { true } else { nil } }.count == 1)
                #expect(
                    (frames(layout) { if case .text(let frame, _) = $0 { frame.maxX } else { nil } }.max() ?? .infinity)
                        <= 393 - ChatMetrics.sideInset - 12)
            }
        }
    }

    @Test("It stands still while its person is waited for")
    func asks() {
        let row = ChatRow.turn([steps("p", .command("a"))], live: .at(.asking(callId: "q")))
        #expect(frames(row.drawn()) { if case .spinner(_, let isStill) = $0 { isStill } else { nil } } == [true])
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
        let row = ChatRow.turn([
            steps("p", .command("a")), words("n", "[a long enough link](https://example.com)"),
            steps("q", .command("b")),
            words("m"),
        ])
        // Small text: there the reach of a line of steps goes on over the words below it.
        let drawn = row.drawn(open: true, size: .extraSmall)
        let cell = ChatRowCell(frame: CGRect(x: 0, y: 0, width: 393, height: drawn.height))
        cell.apply(drawn, rowId: "a", host: host)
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
            drawn.nodes.compactMap { if case .tap(let frame, .openSteps, _) = $0 { frame } else { nil } }.first)
        let both = CGPoint(x: link.minX + 40, y: steps.maxY - 1)
        #expect(both.y > link.minY)
        #expect(cell.hitTest(both, with: nil) is ChatTextView)
    }

    @Test("A finger has 44 for the head and for each line of steps, and none of them takes another's touch")
    func roomForAFinger() {
        let turn = [
            steps("p", .command("a"), .command("b")), words("n"), steps("q", .command("c")), words("m", "再看一眼。"),
            steps("r", .command("d")), words("z"),
        ]
        for size in [UIContentSizeCategory.extraSmall, .large, .accessibilityExtraExtraExtraLarge] {
            let drawn = ChatRow.turn(turn).drawn(open: true, size: size)
            let taps = frames(drawn) { if case .tap(let frame, _, _) = $0 { frame } else { nil } }
            #expect(taps.count == 4)
            #expect(taps.allSatisfy { $0.height >= 44 && $0.minY >= -17 && $0.maxY <= drawn.height + 11 }, "\(taps)")
            for (above, below) in zip(taps, taps.dropFirst()) { #expect(above.maxY <= below.minY) }
        }
    }

    @Test("The chevron after a step, and the mark of a turn at work, grow with the words")
    func marksGrowWithWords() {
        func marks(_ size: UIContentSizeCategory) -> (chevrons: [CGRect], mark: CGFloat, right: CGFloat) {
            let nodes = ChatRow.turn(
                [steps("p", .command("a"), .command("b", String(repeating: "long ", count: 40), running: true))],
                live: .working("b")
            ).drawn(size: size).nodes
            return (
                nodes.compactMap { if case .symbol(let frame, _, _, _, _) = $0 { frame } else { nil } },
                nodes.compactMap { if case .spinner(let frame, _) = $0 { frame.width } else { nil } }.first ?? 0,
                nodes.compactMap { if case .tap(let frame, _, _) = $0 { frame.maxX } else { nil } }.max() ?? 0
            )
        }
        let usual = marks(.large)
        let large = marks(.extraExtraExtraLarge)
        #expect(usual.chevrons.map(\.width) == [12] && usual.mark == 16)
        #expect(large.chevrons.count == 1 && large.chevrons.allSatisfy { $0.width >= 16 } && large.mark >= 21)
        // Words that fill the line leave it its room.
        #expect(large.chevrons.allSatisfy { $0.maxX <= large.right + 0.5 })
    }

    @Test(
        "A call without a result runs or waits while the server has it among the turn's steps, and else was broken off")
    func cutOnlyBySayOfTheServer() {
        let entry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "m",
                parts: [
                    .toolCall(
                        callId: "c", name: "bash", args: .object([:]), step: ToolStepLabel(verb: .say, target: "跑测试"))
                ],
                turn: "u"))
        func step(_ live: LiveTurn?) -> (running: Bool, interrupted: Bool)? {
            let items = MessageParser.buildDisplayItems(from: [entry], live: live)
            guard case .assistant(_, let segments, _, _, _, _, _, _, _, _)? = items.first,
                case .process(_, let steps)? = segments.first,
                case .tool(_, _, _, _, _, let running, let detail)? = steps.first
            else { return nil }
            return (running, detail?.interrupted ?? false)
        }
        #expect(step(.working("c", id: "u"))! == (true, false))
        #expect(step(.at(.working(calls: ["d"]), id: "u", runs: ["d"], waits: ["c"]))! == (true, false))
        #expect(step(nil)! == (false, true))
        L10n.withLanguage(.zhHans) {
            func lines(_ live: LiveTurn?) -> [String] {
                ChatRow.rows(items: MessageParser.buildDisplayItems(from: [entry], live: live), live: live).flatMap {
                    $0.lines()
                }
            }
            #expect(!lines(.working("c", id: "u")).contains { $0.contains(L10n.t("chat.row.cut")) })
            #expect(lines(nil).last == L10n.t("chat.row.cutResume"))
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
            let rows = ChatRow.rows(items: built)
            #expect(rows.count == 1)
            if case .assistant(_, _, let stop, _, _, _, _, _) = rows[0].kind {
                #expect(stop == .length)
            } else {
                Issue.record("Expected assistant row")
            }
            #expect(rows[0].lines().contains(L10n.t("chat.row.truncatedResume")))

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
                items: MessageParser.buildDisplayItems(from: recoveredEntries))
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

    @Test("A failed step looks like any other step: no word after it, and the usual gray")
    func failedStepIsQuiet() {
        let label = ToolStepLabel(verb: .run, target: "./x.sh", activity: .script)
        let drawn = ChatRow.turn([steps("p", .command("x", label.text(running: false), failed: true)), words("m")])
            .drawn(open: true)
        let words = label.text(running: false)
        let line = frames(drawn) { node -> NSAttributedString? in
            if case .text(_, let text) = node, text.attributed.string.hasPrefix(words) { text.attributed } else { nil }
        }.first
        #expect(line?.string == words)
        if let line, let color = line.attribute(.ctForegroundColor, at: 0, effectiveRange: nil) {
            #expect((color as! CGColor) == palette.muted)
        }
    }

    @Test("A thought row draws its inline Markdown instead of showing the markers")
    func thoughtRowsRenderInlineMarkdown() {
        let font = ChatMetrics.footnote
        let attr = ChatMarkdown.thought(
            "**Inspect disclosure**\nCheck *each* row and `open` it.", font: font, color: palette.muted)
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
        #expect(ChatMarkdown.thought("**Insp", font: font, color: palette.muted).string == "Insp")
        #expect(
            ChatMarkdown.thought("**Plan**\nRun `pnpm ver", font: font, color: palette.muted).string
                == "Plan\nRun pnpm ver")
        #expect(
            ChatMarkdown.thought("Compute x ** 2 here", font: font, color: palette.muted).string
                == "Compute x ** 2 here")
        // A live row's tail is cut from what is drawn, so no half marker is left at the cut.
        let long = "**Plan**\n" + String(repeating: "Read the **build** log. ", count: 8)
        let tail = ChatMarkdown.thought(long, font: font, color: palette.muted, tail: 90)
        #expect(
            tail.string.hasPrefix("…") && tail.length == 91 && !tail.string.contains("*") && !tail.string.contains("\n")
        )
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

    @Test("A step has the same name while it runs as once it is done, but in English, which has no other word for it")
    func toolWordsFollowRunning() {
        let label = ToolStepLabel(verb: .run, target: "./build-a.sh", activity: .script)
        func name(_ isRunning: Bool) -> String { ChatStepWords(names: StepNames()).name(label, isRunning: isRunning) }
        L10n.withLanguage(.zhHans) { #expect(name(true) == "运行 ./build-a.sh" && name(false) == name(true)) }
        L10n.withLanguage(.en) { #expect(name(true) == "Running ./build-a.sh" && name(false) == "Run ./build-a.sh") }
    }
}
