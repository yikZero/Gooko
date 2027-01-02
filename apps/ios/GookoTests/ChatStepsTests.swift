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

    /// At work on `live`, or over.
    private func turn(_ steps: [ProcessStep], live: LiveTurn? = nil) -> [ChatRow] {
        [.turn([.process(id: "p", steps: steps)], live: live)]
    }

    private func words(_ model: ChatStepsModel) -> [String] {
        model.steps.map { if case .tool(let tool) = $0 { tool.detail?.label.target ?? "" } else { "thought" } }
    }

    /// The sheet the first line of the opened timeline brings up.
    private func opened(_ rows: [ChatRow]) throws -> ChatStepsModel {
        let ref = try #require(taps(rows).first)
        return try #require(ChatStepsModel(ref, rows: rows, names: StepNames()))
    }

    /// What a tap on each line of its steps asks for, with its head open.
    private func taps(_ rows: [ChatRow]) -> [ChatStepsRef] {
        rows[0].drawn(open: true).nodes.compactMap {
            if case .tap(_, .openSteps(let ref), _) = $0 { ref } else { nil }
        }
    }

    @Test("Every line that can be tapped finds its steps, and a line of several calls all of them")
    func tapsFindTheirSteps() throws {
        let rows: [ChatRow] = [
            .turn([
                .process(id: "p", steps: [call("a", reads: "a.swift"), call("b", reads: "b.swift")]),
                .text(id: "n", markdown: "Both are fine."),
                .process(id: "q", steps: [call("c", reads: "c.swift")]),
                .text(id: "m", markdown: "Done."),
            ])
        ]
        let models = try taps(rows).map { try #require(ChatStepsModel($0, rows: rows, names: StepNames())) }
        #expect(models.map(words) == [["a.swift", "b.swift"], ["c.swift"]])
        #expect(models.map(\.isList) == [true, false])
    }

    @Test("So does the line of steps that came after the answer, which stands above it")
    func stepsAfterTheAnswer() throws {
        let row = ChatRow.turn([
            .text(id: "m", markdown: "Done."),
            .process(id: "p", steps: [call("a", reads: "a.swift"), call("b", reads: "b.swift")]),
        ])
        #expect(words(try opened([row])) == ["a.swift", "b.swift"])
    }

    @Test("A call opened while it runs gets its output in the open sheet")
    func runningCallEnds() throws {
        let model = try opened(turn([call("a", reads: "a.swift", running: true)], live: .working("a")))
        let shown = model.steps.map(\.id)
        model.follow(turn([call("a", reads: "a.swift", output: "import UIKit")]), names: StepNames())
        guard case .tool(let tool) = model.steps[0] else { return #expect(Bool(false), "a call") }
        #expect(!tool.isRunning && tool.output == "import UIKit")
        // The same step to the sheet: its page is not taken away while it is read.
        #expect(model.steps.map(\.id) == shown)
    }

    @Test("A picture a call returns comes into the sheet opened while the call ran")
    func pictureArrives() throws {
        let model = try opened(turn([call("a", reads: "a.png", running: true)], live: .working("a")))
        let image = AssistantToolImage(
            id: "i", name: "read", file: FileObject(id: "f", name: "a.png", mediaType: "image/png", size: 1),
            callId: "a")
        model.follow(
            [.turn([.process(id: "p", steps: [call("a", reads: "a.png")])], images: [image])], names: StepNames())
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

    @Test("A lookup opened while it ran is over in its sheet too, though its line is gone")
    func lookupEnds() throws {
        let model = try opened(
            turn([call("look", reads: "tools", running: true, minor: true)], live: .working("look")))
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
            turn([
                step("a", "Run tests", ms: 2400), step("b", long, ms: 45200), step("c", long, interrupted: true),
                step("d", long, risks: [.push], running: true), step("e", "Run tests", running: true),
            ]))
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
        if case .thought(_, let text, _) = model.steps.first, model.steps.count == 1 { text } else { nil }
    }

    @Test("What is being thought opens, grows in the sheet, and stays there whole once the turn goes on and ends")
    func liveThoughtStays() throws {
        let begun = "先看日志。小心⚠"
        // The rest of the last character comes with what follows.
        let more = begun + "\u{FE0F}\n\n再"
        let whole = more + "跑测试。"
        func thinking(_ text: String, _ part: String = "th") -> LiveTurn {
            .at(.thinking(part: part), writes: [.thought(text, part)])
        }
        let read = call("a", reads: "a.swift", output: "")
        let first = turn([read], live: thinking(begun))
        let ref = try #require(taps(first).last)
        #expect(ref == .thought("th"))
        let model = try #require(ChatStepsModel(ref, rows: first, names: StepNames()))
        let page = model.steps[0].id
        #expect(thought(model) == begun)
        // It is told with the step it led to.
        let next = { (running: Bool) in ProcessStep.command("b", running: running, thought: nil).thinking("th", whole) }
        let later: [(rows: [ChatRow], shows: String)] = [
            (turn([read], live: thinking(more)), more),
            // The connection is lost for a while.
            ([], more),
            (turn([read, next(true)], live: .working("b")), whole),
            (turn([read, next(false)], live: thinking("先看结果。", "th2")), whole),
            (turn([read, next(false)]), whole),
            ([], whole),
        ]
        for state in later {
            model.follow(state.rows, names: StepNames())
            #expect(thought(model) == state.shows)
            // Its page is the same one, or it would be drawn anew under the reader.
            #expect(model.steps[0].id == page)
        }
    }

    @Test("What a command prints goes on in its open sheet, until it is done")
    func outputGoesOn() throws {
        let command = ProcessStep.command("b", running: true, thought: nil)
        func printed(_ tail: String) -> LiveTurn { .at(.working(calls: ["b"]), runs: ["b"], tail: tail) }
        let rows = turn([command], live: printed("one"))
        let model = try #require(ChatStepsModel(.step("b"), rows: rows, names: StepNames(), live: printed("one")))
        #expect(model.output(of: "b") == "one")
        model.follow(rows, names: StepNames(), live: printed("one\ntwo"))
        #expect(model.output(of: "b") == "one\ntwo")
        model.follow(turn([.command("b", running: false, thought: nil)]), names: StepNames())
        #expect(model.output(of: "b") == nil)
    }

    @Test("A command new in an open list of steps has what it printed already")
    func outputOfNewStep() throws {
        func commands(_ ids: [String], printed tail: String) -> ([ChatRow], LiveTurn) {
            let live = LiveTurn.at(.working(calls: ids), runs: ids, tail: tail)
            return (turn(ids.map { .command($0, running: true, thought: nil) }, live: live), live)
        }
        let (first, one) = commands(["a", "b"], printed: "one")
        let ref = try #require(taps(first).first { if case .group = $0 { true } else { false } })
        let model = try #require(ChatStepsModel(ref, rows: first, names: StepNames(), live: one))
        let (next, two) = commands(["a", "b", "c"], printed: "two")
        model.follow(next, names: StepNames(), live: two)
        #expect(model.steps.map(\.id) == ["a", "b", "c"])
        #expect(model.output(of: "c") == "two")
    }

    @Test("Steps that are no longer in the list stay in the open sheet")
    func rowGone() throws {
        let rows = turn([call("a", reads: "a.swift")])
        let model = try opened(rows)
        model.follow([], names: StepNames())
        #expect(words(model) == ["a.swift"])
    }
}

extension ProcessStep {
    /// The same call, with the thought that led to it.
    fileprivate func thinking(_ id: String, _ text: String) -> ProcessStep {
        guard case .tool(let call, let name, let summary, let isError, let output, let isRunning, let detail?) = self
        else { return self }
        return .tool(
            id: call, name: name, summary: summary, isError: isError, output: output, isRunning: isRunning,
            detail: ToolStepDetail(
                label: detail.label, input: detail.input, thoughts: [.init(id: id, text: text)]))
    }
}
