import Foundation
import Testing
import UIKit

@testable import Gooko

/// An `ask_user` card its running turn waits on (protocol 14): the dock says
/// so, the card shows while the turn runs, the live line says it waits on the person, and what was chosen comes with
/// the call's result and is the turn's receipt.
@Suite("A card the running turn waits on")
struct InTurnAskTests {
    /// A dock with one card; what is given goes into the card, and into its payload.
    private func dock(_ card: String, payload: String = "") throws -> Dock {
        let json = """
            {"queue":[],"handoff":[],"notes":[],"notices":[],"attention":[{"id":"ask-3","kind":"question",\
            "createdAt":1,\(card)"payload":{"callId":"ask-3",\(payload)"questions":[{"id":"ask-3:0","callId":"ask-3",\
            "index":0,"question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}}]}
            """
        return try JSONDecoder().decode(Dock.self, from: Data(json.utf8))
    }

    @Test("The dock marks the card its turn waits on; a parked one, and an older server's, are not")
    func dockDecodesInTurn() throws {
        #expect(try dock(#""inTurn":true,"#).pendingDecision?.inTurn == true)
        #expect(try dock("").pendingDecision?.inTurn == false)
        let encoded = try JSONEncoder().encode(try dock(#""inTurn":true,"#).attention[0])
        #expect(
            try JSONDecoder().decode(AttentionItem.self, from: encoded) == (try dock(#""inTurn":true,"#).attention[0]))
    }

    @Test("A card the turn goes on without shows while it runs, and does not hold it")
    func cardTheTurnGoesOnWithout() throws {
        let batch = try #require(
            dock(#""inTurn":true,"#, payload: #""keepsWorking":true,"#).pendingDecision)
        #expect(batch.inTurn)
        #expect(!batch.holdsTurn)
    }

    @Test("What the cards got while the turn waited is its receipt, ahead of a later card answered by message")
    func answersComeWithTheResult() throws {
        let entries: [ProjectedEntry] = try JSONDecoder().decode(
            [ProjectedEntry].self,
            from: Data(
                #"""
                [{"seq":1,"id":"a1","timestamp":1000,"kind":"assistant","expectingTools":true,"parts":[{"type":"text","text":"One thing first."},{"type":"tool_call","callId":"ask-3","name":"ask_user","args":{},"step":{"verb":"ask","activity":"ask"},"questions":[{"id":"ask-3:0","callId":"ask-3","index":0,"question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}]},
                 {"seq":2,"id":"r2","timestamp":61000,"kind":"tool_result","callId":"ask-3","toolName":"ask_user","isError":false,"durationMs":60000,"answers":[{"question":"Which branch?","answer":"dev"}]},
                 {"seq":3,"id":"a3","timestamp":64000,"turnMs":3000,"kind":"assistant","parts":[{"type":"text","text":"On dev."}]}]
                """#.utf8))
        var results: [String: ToolResultSummary] = [:]
        for entry in entries {
            if let extracted = MessageParser.extractToolResult(from: entry) {
                results[extracted.callId] = extracted.summary
            }
        }
        let assistants = entries.compactMap { entry -> ProjectedAssistantEntry? in
            if case .assistant(let a) = entry { a } else { nil }
        }
        let turn = try #require(MessageParser.buildAssistantTurn(from: assistants, toolResults: results))
        guard case .assistant(_, let segments, _, _, _, let durationMs, _, _, let asks) = turn else {
            Issue.record("no turn")
            return
        }
        let dev = [AnsweredItem(question: "Which branch?", answer: "dev")]
        #expect(asks == TurnAsks(asked: true, answered: dev))
        // What it said before it asked is not the answer: with steps in the turn it goes under the head with them.
        #expect(segments.map(\.id) == ["text-1-0", "text-3-0"])
        let folded = MessageParser.foldFinishedSegments(
            [.process(id: "p", steps: [.thinking(id: "t", text: "Hm")])] + segments)
        #expect(folded.segments.map(\.id) == ["p", "text-3-0"])
        // As the server counted it on the last message: less the minute it waited on its person.
        #expect(durationMs == 3_000)

        let rows = ChatRow.rows(items: [turn], draft: [], isGenerating: false)
        #expect(rows.first?.decisionAnswers == dev)
        #expect(rows.first?.absorbedIds == [])

        let later = [AnsweredItem(question: "Which branch?", answer: "main")]
        let both = ChatRow.rows(
            items: [turn, .user(id: "u4", text: "", files: [], answers: later)], draft: [], isGenerating: false)
        #expect(both.count == 1)
        #expect(both[0].decisionAnswers == dev + later)
    }

    @Test("While the turn waits on its card, the live line says so and its steps rest")
    func liveLineWaits() {
        L10n.withLanguage(.zhHans) {
            let asking: DisplayItem = .assistant(
                id: "a1", segments: [.process(id: "p1", steps: [.thinking(id: "t1", text: "想一下")])], toolImages: [],
                stop: nil, files: [:], asks: TurnAsks(asked: true))
            let waiting = ChatRow.rows(items: [asking], draft: [], isGenerating: true, waitingForAnswer: true)
            // Its head says so, over the steps it had come to.
            #expect(waiting.map(\.id) == ["a1"])
            func said(_ row: ChatRow) -> [String] {
                let context = ChatLayoutContext(
                    width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: [],
                    elapsedSec: row.isLiveWorking ? 5 : nil)
                return ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap {
                    if case .text(_, let text) = $0 { text.attributed.string } else { nil }
                }
            }
            #expect(said(waiting[0]) == ["等你回答", "想一下"])
            // The call that asks is no step beside it.
            let call = ProcessStep.tool(
                id: "draft-tool-c", name: "ask_user", summary: "", isError: false, output: nil, isRunning: true,
                detail: ToolStepDetail(label: ToolStepLabel(verb: .ask, target: "Branch", activity: .ask), input: ""))
            let running = ChatRow.rows(
                items: [asking], draft: [.process(id: "d", steps: [call])], isGenerating: true, waitingForAnswer: true)
            #expect(running.flatMap(said) == ["等你回答", "想一下"])
            let working = ChatRow.rows(items: [asking], draft: [], isGenerating: true)
            #expect(working.count == 1 && said(working[0]).first == "处理中 5 秒")
            // One that asked and did nothing else has no row: the line below says it.
            let bare: DisplayItem = .assistant(
                id: "a1", segments: [], toolImages: [], stop: nil, files: [:], asks: TurnAsks(asked: true))
            let alone = ChatRow.rows(items: [bare], draft: [], isGenerating: true, waitingForAnswer: true)
            #expect(alone.map(\.kind) == [.thinking(label: "等你回答")])
        }
    }
}
