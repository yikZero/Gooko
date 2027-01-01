import Foundation
import Testing
import UIKit

@testable import Gooko

// What opens in a chat, and closes again, in the scroll lab.

/// Everything in a chat that opens in place, by what a person sees.
enum LabOpening: CaseIterable {
    case longMessage, wordsHandedOn, wakeUp, wakeUpInHead, results, notesUnderResults, notice, compaction, error, steps

    private static let long = (1...60).map { "第 \($0) 点：打开和收起的时候，点的那一行不动，新露出来的文字要和它一起出现。" }
        .joined(separator: "\n\n")

    /// Whether `key` (`ChatRow.expansionKeys`) is what this one opens by.
    func opens(by key: String) -> Bool {
        switch self {
        case .longMessage: key.hasPrefix("user:")
        case .wordsHandedOn: key.hasPrefix("said:")
        case .wakeUp, .results, .notice: key.hasPrefix("notice:") && !key.hasSuffix(":rest")
        case .notesUnderResults: key.hasPrefix("notice:") && key.hasSuffix(":rest")
        case .wakeUpInHead, .steps: key.hasPrefix("turn:")
        case .compaction: key.hasPrefix("compaction:")
        case .error: key.hasPrefix("err:")
        }
    }

    /// A turn that has it, and the id of the row it is in.
    func turn() -> (entries: [ProjectedEntry], row: String) {
        let asked = ProjectedEntry.user(ProjectedUserEntry(seq: 9_000, id: "open-u", text: "怎么样了？"))
        func reply(_ stop: EntryStop? = nil) -> ProjectedEntry {
            .assistant(ProjectedAssistantEntry(seq: 9_002, id: "open-a", parts: [.text(text: "都好了。")], stop: stop))
        }
        func wakeUp(absorb: Bool) -> ProjectedEntry {
            .trigger(
                ProjectedTriggerEntry(
                    seq: 9_001, id: "open-t", intent: "job", name: "Background command", absorb: absorb,
                    line: .job(name: "Run tests", code: 1, failed: true), body: Self.long))
        }
        func results(rest: ProjectedNotesRest?) -> ProjectedEntry {
            let card = RunResultCard(
                kind: "session", conversationId: "session_1", title: "Fix login", state: "done",
                at: LabFixture.start, reply: Self.long, preview: "改好了")
            return .notice(
                ProjectedNoticeEntry(
                    seq: 9_001, id: "open-n",
                    notice: .notes(
                        ProjectedNotesNotice(
                            count: 1, preview: "", body: "", cards: [card], rest: rest,
                            line: .results(ofTasks: true, count: 1, name: "Fix login", errors: 0, stopped: 0)))))
        }
        switch self {
        case .longMessage:
            return ([.user(ProjectedUserEntry(seq: 9_000, id: "open-u", text: Self.long)), reply()], "open-u")
        case .wordsHandedOn:
            let brief = ProjectedUserEntry(
                seq: 9_000, id: "open-u", text: "把保存按钮修好",
                peer: ProjectedPeer(id: "biscuit", conversationId: "assistant_biscuit", name: "Biscuit"),
                said: [Self.long])
            return ([.user(brief), reply()], "open-u")
        case .wakeUp: return ([asked, wakeUp(absorb: false)], "open-t")
        case .wakeUpInHead: return ([asked, wakeUp(absorb: true), reply()], "open-a")
        case .results: return ([asked, results(rest: nil)], "open-n")
        case .notesUnderResults:
            return ([asked, results(rest: ProjectedNotesRest(body: Self.long, preview: "几条", count: 3))], "open-n")
        case .notice:
            let dream = ProjectedNotice.dream(body: Self.long, preview: "整理了记忆")
            return ([asked, .notice(ProjectedNoticeEntry(seq: 9_001, id: "open-n", notice: dream))], "open-n")
        case .compaction:
            let line = ProjectedCompactionEntry(seq: 9_001, id: "open-c", summary: Self.long, asked: true)
            return ([asked, .compaction(line)], "open-c")
        case .error:
            return ([asked, reply(.error(message: "服务器没有回应", raw: Self.long))], "open-a")
        case .steps:
            let (turn, _) = LabFixture.turn(99, seq: 9_000)
            return (turn.entries, turn.row)
        }
    }
}

extension ChatScrollLabTests {
    // At the bottom the list would follow its end, and take the line just tapped away from the finger.
    @Test(
        "Whatever is opened and closed: the line tapped stays under the finger, what comes with it is there at once",
        arguments: LabOpening.allCases, [true, false])
    func opensInPlace(_ opening: LabOpening, last: Bool) async throws {
        let turn = opening.turn()
        let after = last ? [] : (100..<106).flatMap { LabFixture.turn($0, seq: 10_000 + ($0 - 98) * 20).0.entries }
        let lab = try ChatLab("opens-\(opening)", history: fixture.history + turn.entries + after)
        defer { lab.close() }
        await lab.pass(800)
        let row = try #require(lab.controller.rows.first { $0.id == turn.row || $0.absorbedIds.contains(turn.row) })
        let key = try #require(row.expansionKeys.first(where: opening.opens), "in \(row.expansionKeys)")
        if !last { await lab.scroll(toTop: try #require(lab.rowFrame(row.id)).minY - 300) }
        let closed = try #require(lab.rowFrame(row.id)).height
        let top = try #require(lab.top(of: row.id))
        lab.tracked = [row.id]
        lab.record()
        // Closed and opened once more: what was drawn the first time may still be there, or be let go.
        for opens in [true, false, true, false] {
            #expect(lab.controller.displayed[row.id]?.toggles.contains(key) == true, "there is something to tap")
            lab.controller.perform(.toggle(key), rowId: row.id)
            await lab.pass(300)
            #expect((try #require(lab.rowFrame(row.id)).height > closed) == opens)
            lab.expectHeld(row.id, at: top, opens ? "opening" : "closing")
        }
        lab.stopRecording()
        lab.expectCleanFrames("\(opening)")
    }
}

extension ChatRowLayout {
    /// What a tap in the row opens or closes.
    fileprivate var toggles: [String] {
        nodes.compactMap { if case .tap(_, .toggle(let key), _) = $0 { key } else { nil } }
    }
}
