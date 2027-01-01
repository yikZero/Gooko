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
                [{"seq":1,"id":"a1","timestamp":1000,"kind":"assistant","turn":"u1","parts":[{"type":"text","text":"One thing first."},{"type":"tool_call","callId":"ask-3","name":"ask_user","args":{},"step":{"verb":"ask","activity":"ask"},"questions":[{"id":"ask-3:0","callId":"ask-3","index":0,"question":"Which branch?","kind":"decision","multiSelect":false,"options":[]}]}]},
                 {"seq":2,"id":"r2","timestamp":61000,"kind":"tool_result","callId":"ask-3","toolName":"ask_user","isError":false,"durationMs":60000,"answers":[{"question":"Which branch?","answer":"dev"}]},
                 {"seq":3,"id":"a3","timestamp":64000,"turnMs":3000,"kind":"assistant","turn":"u1","reply":{"from":"a3:0","done":true},"parts":[{"type":"text","text":"On dev."}]}]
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
        guard case .assistant(_, let segments, _, _, _, let durationMs, _, _, let asks, let facts) = turn else {
            Issue.record("no turn")
            return
        }
        let dev = [AnsweredItem(question: "Which branch?", answer: "dev")]
        // Between what it said before it asked and what came after.
        #expect(asks == TurnAsks(asked: true, cards: [AnsweredCard(at: 1, answers: dev)]))
        #expect(segments.map(\.id) == ["a1:0", "a3:0"])
        let groups = WorkGroup.of(segments, cards: asks.cards.map(\.at))
        #expect(FoldedTurn(groups, reply: facts.reply, stopped: false).kept == "a3:0")
        // As the server counted it on the last message: less the minute it waited on its person.
        #expect(durationMs == 3_000)

        let rows = ChatRow.rows(items: [turn])
        #expect(rows.first?.cards.flatMap(\.answers) == dev)
        #expect(rows.first?.decisionAnswers == [] && rows.first?.absorbedIds == [])

        let later = [AnsweredItem(question: "Which branch?", answer: "main")]
        let both = ChatRow.rows(
            items: [turn, .user(id: "u4", text: "", files: [], answers: later)])
        #expect(both.count == 1)
        #expect(both[0].cards.flatMap(\.answers) == dev && both[0].decisionAnswers == later)
    }

    @Test("While the turn waits on its card its head says so, and nothing under it is at work")
    func headWaits() {
        L10n.withLanguage(.zhHans) {
            let read = ProcessStep.tool(
                id: "c1", name: "read", summary: "", isError: false, output: "ok", isRunning: false,
                detail: ToolStepDetail(label: ToolStepLabel(verb: .say, target: "读样式"), input: ""))
            let asking: DisplayItem = .assistant(
                id: "a1", segments: [.process(id: "p1", steps: [read])], toolImages: [], files: [:],
                asks: TurnAsks(asked: true), facts: TurnFacts(turn: "t", cardAt: 1))
            func said(_ items: [DisplayItem], _ live: LiveTurn) -> [String] {
                ChatRow.rows(items: items, live: live, now: 1000).flatMap { row in
                    let context = ChatLayoutContext(
                        width: 393, palette: .resolve(UITraitCollection(userInterfaceStyle: .light)), expanded: [],
                        elapsedSec: 5)
                    return ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap { node -> String? in
                        switch node {
                        case .text(_, let text): text.attributed.string
                        case .spinner(_, let isStill): isStill ? "still" : "moves"
                        default: nil
                        }
                    }
                }
            }
            let waits = LiveTurn.at(.asking(callId: "ask"), waits: ["ask"])
            #expect(said([asking], waits) == ["等你回答", "still", "读样式"])
            #expect(said([asking], .at(.thinking(part: nil))) == ["处理中 5 秒", "moves", "思考中"])
            // One that asked and did nothing else has its head alone.
            let bare: DisplayItem = .assistant(
                id: "a1", segments: [], toolImages: [], files: [:], asks: TurnAsks(asked: true),
                facts: TurnFacts(turn: "t", cardAt: 0))
            #expect(said([bare], waits) == ["等你回答", "still"])
        }
    }
}
