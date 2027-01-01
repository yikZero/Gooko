import Foundation
import TearPBT
import TearPBTSwiftTesting
import Testing
@testable import Gooko

@Suite("ConversationReducer Properties")
struct ConversationReducerPropertyTests {
    private static func makeEntry(seq: Int, role: String = "user", text: String = "msg") -> ProjectedEntry {
        switch role {
        case "assistant":
            .assistant(ProjectedAssistantEntry(seq: seq, id: "e-\(seq)", parts: [.text(text: text)]))
        case "toolResult":
            .toolResult(ProjectedToolResultEntry(seq: seq, id: "e-\(seq)", callId: "c-\(seq)", output: text))
        default:
            .user(ProjectedUserEntry(seq: seq, id: "e-\(seq)", text: text))
        }
    }

    /// Frames as a server tells them: what is written grows, a part is added, its entry is stored, the turn ends and the
    /// next one begins. Returns what an app has after each.
    private static func told(_ steps: [Int]) -> [(change: TurnChange, view: ConversationViewState)] {
        var view = ConversationViewState.empty
        var seq = 0
        var told: [(TurnChange, ConversationViewState)] = []
        for (n, step) in steps.enumerated() {
            let count = LiveTurn(wire: view.turn)?.parts.count ?? 0
            let change: TurnChange
            switch step {
            case 0, 1,
                2 where count > 0:
                change = TurnChange(
                    now: Double(n),
                    ops: [
                        .array([
                            "a", .array(["answer", "parts", .number(Double(max(0, count - 1))), "text"]),
                            .string("\(n) "),
                        ])
                    ])
            case 3:
                seq += 1
                change = TurnChange(
                    now: Double(n), entries: [makeEntry(seq: seq, role: "assistant", text: "\(n)")],
                    ops: [.array(["r", LiveTurn.at(id: "u").wire])])
            case 4: change = TurnChange(now: Double(n), ops: [.array(["r", .null])])
            default: change = TurnChange(now: Double(n), ops: [.array(["r", LiveTurn.saying("\(n) ", id: "u").wire])])
            }
            guard let next = try? ConversationReducer.applyTurn(change, to: view) else { continue }
            view = next
            told.append((change, view))
        }
        return told
    }

    @Test(
        "Whichever frames are lost, an app that asks for the whole again has all of it once, and never half a frame",
        .tearProperty(profile: .pr))
    func anyFrameMayBeLost() throws {
        let gen = Gen.tuple(
            Gen.array(Gen.int(in: 0...5), minLength: 1, maxLength: 24), Gen.int(in: 0...23), Gen.int(in: 1...4))
        try checkProperty(gen, config: PropertyConfig(failureDir: "none")) { cx, input in
            let (steps, from, lost) = input
            let told = Self.told(steps)
            var view = ConversationViewState.empty
            var cursor = ConversationCursor(epoch: 1, seq: 0)
            for (n, frame) in told.enumerated() where n < from || n >= from + lost {
                if ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 1, seq: n + 1) {
                    // What it is told then is the whole as of this frame.
                    let whole = told[n].view
                    view = ConversationReducer.applySnapshot(
                        SnapshotPayload(
                            conversation: "c", epoch: 1, seq: n + 1, entries: whole.entries, total: whole.total,
                            state: .idle, turn: whole.turn, unsent: []), preserving: view)
                } else {
                    view = try ConversationReducer.applyTurn(frame.change, to: view)
                }
                cursor = ConversationCursor(epoch: 1, seq: n + 1)
                try cx.assert(view.turn == frame.view.turn, "another turn after frame \(n)")
                try cx.assert(view.entries == frame.view.entries, "other entries after frame \(n)")
            }
        }
    }

    @Test(
        "prependHistory and applySnapshot(preserving:) keep entry sequences strictly unique and ordered",
        .tearProperty(profile: .pr))
    func entriesRemainUniqueAndOrdered() throws {
        let paramsGen = Gen.tuple(
            Gen.int(in: 1...8),
            Gen.int(in: 1...6),
            Gen.int(in: 0...5),
            Gen.int(in: 1...3),
            Gen.int(in: 1...3)
        )
        try checkProperty(paramsGen, config: PropertyConfig(failureDir: "none")) { cx, tuple in
            let (baseStart, prevLen, overlapOffset, prevEpoch, nextEpoch) = tuple
            let prevEntries = (baseStart..<(baseStart + prevLen)).map { Self.makeEntry(seq: $0) }
            var view = ConversationViewState(
                loaded: true,
                epoch: prevEpoch,
                entries: prevEntries,
                total: prevEntries.count,
                state: .idle,
                unsent: [],
                loadingHistory: true
            )

            // Prepend a history page overlapping or strictly older than current window.
            let histStart = max(1, baseStart - 2)
            let histPage = (histStart...baseStart).map { Self.makeEntry(seq: $0) }
            view = ConversationReducer.prependHistory(histPage, to: view)
            let seqsAfterPrepend = view.entries.map(\.seq)
            try cx.assert(Set(seqsAfterPrepend).count == seqsAfterPrepend.count, "duplicate seq after prependHistory")
            try cx.assert(seqsAfterPrepend == seqsAfterPrepend.sorted(), "unsorted seq after prependHistory")
            try cx.assert(!view.loadingHistory, "loadingHistory must clear after prependHistory")

            // Apply a new snapshot with optional overlap and same/different epoch.
            let snapStart = baseStart + overlapOffset
            let snapEntries = (snapStart..<(snapStart + 4)).map { Self.makeEntry(seq: $0) }
            let payload = SnapshotPayload(
                conversation: "main",
                epoch: nextEpoch,
                seq: snapEntries.last?.seq ?? snapStart,
                entries: snapEntries,
                total: snapEntries.count,
                state: .idle,
                unsent: []
            )
            let merged = ConversationReducer.applySnapshot(payload, preserving: view)
            let mergedSeqs = merged.entries.map(\.seq)
            try cx.assert(Set(mergedSeqs).count == mergedSeqs.count, "duplicate seq after applySnapshot(preserving:)")
            try cx.assert(mergedSeqs == mergedSeqs.sorted(), "unsorted seq after applySnapshot(preserving:)")
        }
    }

    @Test("requiresResubscribe matches exact cursor continuity condition", .tearProperty(profile: .pr))
    func requiresResubscribeExact() throws {
        let genInput = Gen.tuple(
            Gen.option(Gen.tuple(Gen.int(in: 0...4), Gen.int(in: 0...10))),
            Gen.int(in: 0...4),
            Gen.int(in: 0...11)
        )
        try checkProperty(genInput, config: PropertyConfig(failureDir: "none")) { cx, tuple in
            let (rawCursor, epoch, seq) = tuple
            let cursor = rawCursor.map { ConversationCursor(epoch: $0.0, seq: $0.1) }
            let expected = cursor == nil || cursor!.epoch != epoch || cursor!.seq + 1 != seq
            try cx.assert(
                ConversationReducer.requiresResubscribe(cursor: cursor, epoch: epoch, seq: seq) == expected,
                "requiresResubscribe mismatch"
            )
        }
    }
}
