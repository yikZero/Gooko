import Foundation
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

    /// What a tap on each line of the opened timeline asks for.
    private func taps(_ rows: [ChatRow]) -> [ChatStepsRef] {
        let layout = ChatRowLayoutEngine.layout(
            rows[0],
            context: ChatLayoutContext(
                width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: ["proc:p"]))
        return layout.nodes.compactMap { if case .tap(_, .openSteps(let ref)) = $0 { ref } else { nil } }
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

    @Test("Steps that are no longer in the list stay in the open sheet")
    func rowGone() throws {
        let rows = turn([call("a", reads: "a.swift")])
        let model = try opened(rows)
        model.follow([], names: StepNames())
        #expect(words(model) == ["a.swift"])
    }
}
