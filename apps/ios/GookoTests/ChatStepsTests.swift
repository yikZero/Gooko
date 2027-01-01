import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Gooko

@Suite("The steps in an open sheet")
@MainActor
struct ChatStepsTests {
    private func call(
        _ id: String, reads file: String, running: Bool = false, output: String? = nil, minor: Bool = false
    ) -> ProcessStep {
        .tool(
            id: id, name: "read", summary: file, isError: false, output: output, isRunning: running,
            detail: ToolStepDetail(
                label: ToolStepLabel(verb: .read, target: file, group: .read, minor: minor),
                input: "{\"path\": \"\(file)\"}"))
    }

    private func turn(_ steps: [ProcessStep], streaming: Bool = false) -> [ChatRow] {
        [
            ChatRow(
                id: streaming ? "live-draft" : "turn",
                kind: .assistant(
                    segments: [.process(id: "p", steps: steps)], toolImages: [], stop: nil, files: [:],
                    streaming: streaming), gapAbove: 0)
        ]
    }

    private func words(_ model: ChatStepsModel) -> [String] {
        model.steps.map { if case .tool(let tool) = $0 { tool.detail?.label.target ?? "" } else { "thought" } }
    }

    /// The sheet the first line of the opened timeline brings up.
    private func opened(_ rows: [ChatRow]) throws -> ChatStepsModel {
        let ref = try #require(taps(rows).first)
        return try #require(ChatStepsModel(ref, rows: rows, names: StepNames()))
    }

    /// What a tap on each line of the timeline asks for, opened if not said otherwise.
    private func taps(_ rows: [ChatRow], expanded: Set<String> = ["proc:p"]) -> [ChatStepsRef] {
        let layout = ChatRowLayoutEngine.layout(
            rows[0],
            context: ChatLayoutContext(
                width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: expanded))
        return layout.nodes.compactMap { if case .tap(_, .openSteps(let ref), _) = $0 { ref } else { nil } }
    }

    @Test("Every line that can be tapped finds its steps, and a line of several calls all of them")
    func tapsFindTheirSteps() throws {
        let rows = turn([
            call("a", reads: "a.swift"), call("b", reads: "b.swift"), .narration(id: "n", text: "Both are fine."),
            call("c", reads: "c.swift"), .thinking(id: "t", text: "That is all."),
            .thinking(id: "u", text: "Or is it?"), .narration(id: "m", text: "Done."),
        ])
        let models = try taps(rows).map { try #require(ChatStepsModel($0, rows: rows, names: StepNames())) }
        #expect(models.map(words) == [["a.swift", "b.swift"], ["c.swift"]])
        // What was thought before the last words is in the step before it.
        guard case .tool(let last) = models[1].steps[0] else { return #expect(Bool(false), "a call") }
        #expect(last.after == "That is all.\n\nOr is it?")
        // A turn without a call has a line for its thought.
        let thinking = turn([.thinking(id: "t", text: "That is all."), .narration(id: "m", text: "Done.")])
        #expect(words(try opened(thinking)) == ["thought"])
    }

    @Test("A call opened while it runs gets its output in the open sheet, though the stored turn has another id for it")
    func runningCallEnds() throws {
        let live = turn([call("draft-tool-a", reads: "a.swift", running: true)], streaming: true)
        let model = try opened(live)
        let shown = model.steps.map(\.id)
        model.follow(turn([call("a", reads: "a.swift", output: "import UIKit")]), names: StepNames())
        guard case .tool(let tool) = model.steps[0] else { return #expect(Bool(false), "a call") }
        #expect(!tool.isRunning && tool.output == "import UIKit")
        // The same step to the sheet: its page is not taken away while it is read.
        #expect(model.steps.map(\.id) == shown)
    }

    @Test("A picture a call returns comes into the sheet opened while the call ran")
    func pictureArrives() throws {
        let model = try opened(turn([call("draft-tool-a", reads: "a.png", running: true)], streaming: true))
        let image = AssistantToolImage(
            id: "i", name: "read", file: FileObject(id: "f", name: "a.png", mediaType: "image/png", size: 1),
            callId: "a")
        let stored = ChatRow(
            id: "turn",
            kind: .assistant(
                segments: [.process(id: "p", steps: [call("a", reads: "a.png")])], toolImages: [image], stop: nil,
                files: [:], streaming: false), gapAbove: 0)
        model.follow([stored], names: StepNames())
        guard case .tool(let tool) = model.steps[0] else { return #expect(Bool(false), "a call") }
        #expect(tool.images == [image])
    }

    @Test("An open list gets the calls that join its line; the details of one call stay on that call")
    func nextCallJoins() throws {
        let one = turn([call("a", reads: "a.swift")])
        let two = turn([call("a", reads: "a.swift"), call("b", reads: "b.swift")])
        let three = turn([
            call("a", reads: "a.swift"), call("b", reads: "b.swift"), call("c", reads: "c.swift"),
        ])
        let single = try opened(one)
        let list = try opened(two)
        single.follow(three, names: StepNames())
        list.follow(three, names: StepNames())
        #expect(words(single) == ["a.swift"])
        #expect(words(list) == ["a.swift", "b.swift", "c.swift"])
    }

    @Test("A call that leaves the line it was opened from keeps its page")
    func callLeavesLine() throws {
        let model = try opened(turn([call("a", reads: "a.swift"), call("b", reads: "b.swift")]))
        model.follow(
            turn([
                call("a", reads: "a.swift", output: "import UIKit"), .narration(id: "n", text: "Fine."),
                call("b", reads: "b.swift"),
            ]), names: StepNames())
        #expect(words(model) == ["a.swift", "b.swift"])
        // The one that stayed goes on.
        guard case .tool(let first) = model.steps[0] else { return #expect(Bool(false), "a call") }
        #expect(first.output == "import UIKit")
    }

    @Test("What left the line is not running for ever, and a call from before it goes before it")
    func followsInTurnOrder() throws {
        let model = try opened(
            turn([call("look", reads: "tools", running: true, minor: true), call("b", reads: "b.swift", running: true)])
        )
        #expect(words(model) == ["tools", "b.swift"])
        model.follow(
            turn([
                call("a", reads: "a.swift"), call("look", reads: "tools", minor: true), call("b", reads: "b.swift"),
            ]), names: StepNames())
        #expect(words(model) == ["a.swift", "tools", "b.swift"])
        #expect(!model.steps.contains { if case .tool(let tool) = $0 { tool.isRunning } else { true } })
    }

    @Test("A lookup opened while it ran is over in its sheet too, though its line is gone")
    func lookupEnds() throws {
        let model = try opened(turn([call("look", reads: "tools", running: true, minor: true)], streaming: true))
        model.follow(
            turn([call("look", reads: "tools", output: "two", minor: true), call("b", reads: "b.swift")]),
            names: StepNames())
        guard case .tool(let look) = model.steps[0] else { return #expect(Bool(false), "a call") }
        #expect(words(model) == ["tools"] && !look.isRunning && look.output == "two")
    }

    @Test(
        "What stands at the end of a step is in line with its arrow however many lines the name takes",
        arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge])
    func endOfARow(size: UIContentSizeCategory) async throws {
        /// Its name is in its own words, whatever language the simulator has.
        func step(
            _ id: String, _ name: String, ms: Int? = nil, risks: [ToolStepLabel.Risk] = [], running: Bool = false,
            interrupted: Bool = false
        ) -> ProcessStep {
            .tool(
                id: id, name: "bash", summary: name, isError: false, output: nil, isRunning: running,
                detail: ToolStepDetail(
                    label: ToolStepLabel(verb: .say, target: name, risks: risks), input: "pnpm test", durationMs: ms,
                    interrupted: interrupted))
        }
        let long = "Run the new test without the fix, then once more with it and with the others"
        let model = try opened(
            turn(
                [
                    step("a", "Run tests", ms: 2400), step("b", long, ms: 45200), step("c", long, interrupted: true),
                    step("d", long, risks: [.push], running: true), step("e", "Run tests", running: true),
                ], streaming: true))
        let screen = try RowsOnScreen(
            ChatStepsSheet(model: model, appState: AppState(historyCache: HistoryCacheStore(databaseURL: nil))),
            size: size)
        let rows = await screen.rows(5)
        screen.close()
        try #require(rows.count == 5)
        for row in rows { #expect(abs(row.value.midY - row.chevron.midY) <= 1) }
        // The long names did take a second line; beside a name of one, the time is still on its baseline.
        for row in rows[1...3] { #expect(row.height > rows[0].height + 10) }
        // What a command pushes takes a line of its own, and none of the two from the name.
        #expect(rows[3].height > rows[2].height + 10)
        #expect(abs(rows[0].value.maxY - rows[0].name.maxY) <= 0.5)
    }

    @Test(
        "A long thought leaves room for the command under it, and a short one is whole",
        arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge])
    func thoughtBeforeACommand(size: UIContentSizeCategory) {
        func height(_ text: String) -> CGFloat {
            let page = UIHostingController(rootView: ChatStepThought(text: text))
            page.traitOverrides.preferredContentSizeCategory = size
            return page.sizeThatFits(in: CGSize(width: 337, height: CGFloat.infinity)).height
        }
        // With an empty line between two of them.
        let thoughts = { (count: Int) in Array(repeating: "Look first.", count: count).joined(separator: "\n\n") }
        let twoLines = height(thoughts(2)) - height(thoughts(1))
        #expect(abs(height(thoughts(4)) - height(thoughts(1)) - 3 * twoLines) <= 1)
        #expect(height(thoughts(20)) < 4.5 * twoLines)
        #expect(height(thoughts(20)) == height(thoughts(40)))
    }

    private func thought(_ model: ChatStepsModel) -> String? {
        if case .thought(_, let text) = model.steps.first, model.steps.count == 1 { text } else { nil }
    }

    /// The sheet that the line of a turn at work brings up while it thinks.
    private func openedThought(_ steps: [ProcessStep]) throws -> ChatStepsModel {
        let rows = turn(steps, streaming: true)
        let ref = try #require(taps(rows, expanded: []).first)
        return try #require(ChatStepsModel(ref, rows: rows, names: StepNames()))
    }

    @Test("What is being thought opens, grows in the sheet, and stays there whole once the turn goes on and ends")
    func liveThoughtStays() throws {
        let begun = "先看日志。小心⚠"
        // The rest of the last character comes with what follows.
        let more = begun + "\u{FE0F}\n\n再"
        let whole = more + "跑测试。"
        let model = try openedThought([call("a", reads: "a.swift"), .thinking(id: "draft-think-0", text: begun)])
        let page = model.steps[0].id
        #expect(thought(model) == begun)
        let read = call("a", reads: "a.swift", output: "")
        let ended = ProcessStep.thinking(id: "think-1-0", text: whole)
        let next = ProcessStep.thinking(id: "draft-think-0", text: "先看结果。")
        let later: [(rows: [ChatRow], shows: String)] = [
            (turn([read, .thinking(id: "draft-think-0", text: more)], streaming: true), more),
            // The connection is lost for a while.
            ([], more),
            // Its last words come with the step it led to.
            (turn([read, ended, call("draft-tool-b", reads: "b.swift", running: true)], streaming: true), whole),
            (turn([read, ended, call("b", reads: "b.swift"), next], streaming: true), whole),
            (turn([read, ended, call("b", reads: "b.swift"), next]), whole),
            ([], whole),
        ]
        for state in later {
            model.follow(state.rows, names: StepNames())
            #expect(thought(model) == state.shows)
            // Its page is the same one, or it would be drawn anew under the reader.
            #expect(model.steps[0].id == page)
        }
    }

    @Test("Another thought that begins alike never takes the place of the one that was opened")
    func thoughtsBeginAlike() throws {
        func asked(_ id: String) -> ChatRow {
            ChatRow(id: id, kind: .user(text: "Go on", files: [], answers: [], sender: nil), gapAbove: 0)
        }
        let earlier = [asked("u1")] + turn([.thinking(id: "think-1-0", text: "**Run the tests**\n\nThe first time.")])
        let live = ProcessStep.thinking(id: "draft-think-0", text: "**Run the tests**")
        func now(_ steps: [ProcessStep]) -> [ChatRow] { earlier + [asked("u2")] + turn(steps, streaming: true) }
        let model = try #require(ChatStepsModel(.liveThought, rows: now([live]), names: StepNames()))
        // Its draft is gone, and it is not stored yet.
        model.follow(earlier + [asked("u2")], names: StepNames())
        #expect(thought(model) == "**Run the tests**")
        // It ended, its step ran and the next thought began, all in one update; an older page came too.
        let ended = ProcessStep.thinking(id: "think-2-0", text: "**Run the tests**\n\nAll of them.")
        let next = ProcessStep.thinking(id: "draft-think-0", text: "**Run the tests**\n\nOnce more.")
        model.follow([asked("u0")] + now([ended, call("a", reads: "a.swift"), next]), names: StepNames())
        #expect(thought(model) == "**Run the tests**\n\nAll of them.")
    }

    @Test("A model that thinks in several pieces without a step between them has one thought in the sheet")
    func piecesOfOneThought() throws {
        let pieces: [ProcessStep] = [
            .thinking(id: "draft-think-0", text: "**Look**"), .thinking(id: "draft-think-1", text: "**Compare**"),
        ]
        let model = try openedThought([pieces[0]])
        model.follow(turn(pieces, streaming: true), names: StepNames())
        #expect(thought(model) == "**Look**\n\n**Compare**")
        model.follow(turn(pieces + [call("a", reads: "a.swift", running: true)], streaming: true), names: StepNames())
        #expect(thought(model) == "**Look**\n\n**Compare**")
    }

    @Test("Steps that are no longer in the list stay in the open sheet")
    func rowGone() throws {
        let rows = turn([call("a", reads: "a.swift")])
        let model = try opened(rows)
        model.follow([], names: StepNames())
        #expect(words(model) == ["a.swift"])
    }
}
