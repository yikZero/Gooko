import Foundation
import Testing

@testable import Gooko

@Suite("A turn written into before it said anything")
struct ChatJoinedTurnsTests {
    private func turn(_ id: String, _ segments: [TurnSegment], stop: EntryStop? = nil, ms: Int? = 10_000) -> DisplayItem
    {
        .assistant(id: id, segments: segments, toolImages: [], stop: stop, files: [:], durationMs: ms)
    }
    private func steps(_ id: String, isRunning: Bool = false) -> TurnSegment {
        .process(
            id: "\(id)-proc",
            steps: [.tool(id: id, name: "bash", summary: "ls", isError: false, output: "ok", isRunning: isRunning)])
    }
    private func user(_ id: String) -> DisplayItem { .user(id: id, text: "And this", files: [], answers: []) }
    private var answer: DisplayItem { turn("a2", [steps("c9"), .text(id: "t", markdown: "Done.")], ms: 5000) }

    @Test("Its steps and time go under the reply that came, and a jump to it finds that reply")
    func goesUnderTheReply() throws {
        let rows = ChatRow.rows(
            items: [user("u1"), turn("a0", [steps("c0")]), user("u2"), turn("a1", [steps("c1")]), user("u3"), answer],
            draft: [], isGenerating: false)
        #expect(rows.map(\.id) == ["u1", "u2", "u3", "a2"])
        let last = try #require(rows.last)
        #expect(last.absorbedIds == ["a0", "a1"])
        guard case .assistant(let segments, _, _, _, _, let took, _, _) = last.kind,
            case .process(_, let shown) = segments.first
        else {
            Issue.record("no steps over the reply")
            return
        }
        #expect(shown.map(\.id) == ["c0", "c1", "c9"])
        #expect(took == 25_000)
        #expect(segments.count == 2)
    }

    @Test("It stays where it is when it said something, runs a tool, or something else woke it")
    func staysWhereItIs() {
        func ids(_ first: [DisplayItem]) -> [String] {
            ChatRow.rows(items: first + [user("u2"), answer], draft: [], isGenerating: false).map(\.id)
        }
        let apart = ["a1", "u2", "a2"]
        #expect(ids([turn("a1", [.text(id: "w", markdown: "Looking."), steps("c1")])]) == apart)
        #expect(ids([turn("a1", [steps("c1", isRunning: true)])]) == apart)
        #expect(ids([turn("a1", [steps("c1")])]) == ["u2", "a2"])
    }

    @Test(
        "What is on screen stays: the newest turn as a reply comes, and a reply as an older page brings the turn before"
    )
    func staysOnScreen() {
        let first = turn("a1", [steps("c1")])
        func ids(_ items: [DisplayItem], after places: [String: String]) -> [String] {
            ChatRow.rows(items: items, draft: [], isGenerating: false, places: places).map(\.id)
        }
        let all = [first, user("u2"), answer]
        #expect(ids(all, after: ["a1": "a1"]) == ["a1", "u2", "a2"])
        #expect(ids(all, after: ["u2": "u2", "a2": "a2"]) == ["a1", "u2", "a2"])
        #expect(ids(all, after: ["a1": "a2", "u2": "u2", "a2": "a2"]) == ["u2", "a2"], "joined once, it stays so")
    }
}
