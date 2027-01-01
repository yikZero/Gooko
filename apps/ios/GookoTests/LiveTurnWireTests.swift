import Foundation
import Testing

@testable import Gooko

/// The turns of test/fixtures/turn-scenes.json, recorded from a real agent: this app's own reading of the operations has to
/// come to what the server had, or a phone shows another turn than the computer does.
@Suite("The turn that goes on")
struct LiveTurnWireTests {
    private struct Scene: Decodable {
        struct Shown: Decodable {
            let after: Int
            let facts: JSONValue
        }
        let name: String
        let frames: [JSONValue]
        let shows: [Shown]
    }

    private static func scenes() throws -> [Scene] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/turn-scenes.json")
        return try JSONDecoder().decode([Scene].self, from: Data(contentsOf: file))
    }

    /// Read as the app does, from the frames as they come. `lost`: the one that never arrives, after which the app asks
    /// for all of it again and gets what the server has by then. `each`: after each frame it took.
    @MainActor
    private static func play(
        _ frames: [ServerMessage], lost: Int = -1, each: (ConversationViewModel, Int) throws -> Void = { _, _ in }
    ) throws -> ConversationViewModel {
        let chat = ConversationViewModel(id: "s")
        var seq: Int?
        func take(_ frame: ServerMessage) throws -> Bool {
            switch frame {
            case .snapshot(let payload):
                seq = payload.seq
                chat.applySnapshot(payload)
            case .turn(_, _, let next, let change):
                guard next == seq.map({ $0 + 1 }) else { return false }
                seq = next
                try chat.applyTurn(change)
                chat.flushWords()
            case .dock(_, _, let next, let dock):
                guard next == seq.map({ $0 + 1 }) else { return false }
                seq = next
                chat.applyDock(frame: dock)
            case .state(_, _, let next, _), .entryUpdated(_, _, let next, _, _):
                guard next == seq.map({ $0 + 1 }) else { return false }
                seq = next
            default: break
            }
            return true
        }
        for (at, frame) in frames.enumerated() where at != lost {
            if try !take(frame) {
                let whole = try play(Array(frames[...at]))
                guard let next = frame.seq else { continue }
                let (view, total) = (whole.rawState, whole.total)
                _ = try take(
                    .snapshot(
                        SnapshotPayload(
                            conversation: "s", epoch: 1, seq: next, entries: view.entries, total: total,
                            state: view.state, turn: view.turn, dock: view.dock)))
            }
            try each(chat, at)
        }
        return chat
    }

    /// All that is drawn of its turns: what they said, and their steps.
    @MainActor
    private static func drawn(_ chat: ConversationViewModel) -> [(row: ChatRow, groups: [Gooko.WorkGroup])] {
        ChatRow.rows(
            items: chat.displayItems, live: chat.turn, now: (chat.turn?.since ?? 0) + 1000,
            organized: chat.organizedFirst
        ).compactMap { row in
            guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind else { return nil }
            return (row, WorkGroup.of(segments, cards: row.cards.map(\.at)))
        }
    }

    /// Holds each frame to the one before it: what was said stays, grows and stands once.
    @MainActor
    private final class Words {
        let name: String
        private var before: [String: String] = [:]
        init(_ name: String) { self.name = name }

        func hold(_ chat: ConversationViewModel, _ at: Int) {
            let groups = drawn(chat).flatMap(\.groups)
            let keys = groups.map(\.key).filter { $0 != "after:" }
            #expect(Set(keys).count == keys.count, "\(name), frame \(at): something stands twice: \(keys)")
            let now = Dictionary(groups.compactMap { group in group.words.map { (group.key, $0) } }) { $1 }
            // An answer whose agent died was never stored: the model writes it anew.
            if !(name.hasPrefix("died-writing") && chat.turn?.now == .starting(queued: false)) {
                for (key, text) in before {
                    let begun = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    #expect(
                        now[key]?.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(begun) == true,
                        "\(name), frame \(at): “\(text)” became “\(now[key] ?? "nothing")”")
                }
            }
            before = now
        }
    }

    @Test("Each recorded turn is read as the server had it, and every state of it is known here")
    @MainActor
    func readsEveryScene() throws {
        let scenes = try Self.scenes()
        #expect(scenes.count >= 20)
        for scene in scenes {
            let shows = Dictionary(uniqueKeysWithValues: scene.shows.map { ($0.after, $0.facts) })
            let words = Words(scene.name)
            let frames = try scene.frames.map { try $0.decoded(as: ServerMessage.self) }
            let end = try Self.play(frames) { chat, at in
                let (turn, wire) = (chat.turn, chat.rawState.turn ?? .null)
                #expect((turn == nil) == (wire == .null), "\(scene.name), frame \(at): \(wire)")
                words.hold(chat, at)
                if let facts = shows[at] {
                    #expect((wire["now"] ?? .null) == facts["now"], "\(scene.name), frame \(at)")
                    #expect((wire["clock"] ?? .null) == facts["clock"], "\(scene.name), frame \(at)")
                    #expect((wire["id"] ?? .null) == facts["turn"], "\(scene.name), frame \(at)")
                    #expect(Self.steps(chat) == Self.steps(facts), "\(scene.name), frame \(at)")
                }
                guard let turn, let (row, groups) = Self.drawn(chat).last, let work = row.work else { return }
                // Between two things said nothing is left without a word on what goes on.
                switch turn.now {
                case .thinking, .writing, .working, .organizing, .retrying:
                    #expect(work.line != nil, "\(scene.name), frame \(at): nothing says what it does: \(turn.now)")
                case .saying:
                    let own = groups.last?.withoutOpenThought.standingSteps(isLast: true) ?? []
                    #expect(groups.last?.words != nil && own.isEmpty, "\(scene.name), frame \(at): steps under it")
                default: break
                }
            }
            #expect(end.turn == nil, "\(scene.name) is over")
            // Each turn has a row of its own, also when nothing is shown between two of them.
            let rows = end.displayItems.compactMap { item -> String? in
                guard case .assistant(_, _, _, _, _, _, _, _, _, let facts) = item else { return nil }
                return facts.turn
            }
            let turns = end.rawState.entries.compactMap { entry -> String? in
                if case .assistant(let reply) = entry { reply.turn } else { nil }
            }
            #expect(Set(rows) == Set(turns), "\(scene.name): \(rows)")
            for (row, groups) in Self.drawn(end) where row.fold?.answered == true {
                #expect(groups.last?.key == row.fold?.kept, "\(scene.name): the answer is not its last words")
            }
        }
    }

    @Test("A frame that is lost on the way changes nothing of what is shown once the next has come")
    @MainActor
    func lostFrame() throws {
        for scene in try Self.scenes() {
            let frames = try scene.frames.map { try $0.decoded(as: ServerMessage.self) }
            let whole = try Self.play(frames)
            // Not the last one: that it is missing shows with the next.
            for lost in 1..<(frames.count - 1) {
                let words = Words("\(scene.name), \(lost) lost")
                let end = try Self.play(frames, lost: lost) { words.hold($0, $1) }
                #expect(end.displayItems == whole.displayItems && end.turn == whole.turn, "\(words.name)")
            }
        }
    }

    /// Each step a turn has and how it ended, or what it does.
    @MainActor
    private static func steps(_ chat: ConversationViewModel) -> [String] {
        chat.displayItems.flatMap { item -> [String] in
            guard case .assistant(_, let segments, _, _, _, _, _, _, _, _) = item else { return [] }
            return segments.flatMap { segment -> [String] in
                guard case .process(_, let steps) = segment else { return [] }
                return steps.compactMap { step in
                    guard case .tool(let id, _, _, let isError, _, let isRunning, let detail) = step else { return nil }
                    return
                        "\(id) \(isRunning ? "on" : detail?.interrupted == true ? "off" : isError ? "failed" : "done")"
                }
            }
        }
    }

    private static func steps(_ facts: JSONValue) -> [String] {
        (facts["turns"]?.arrayValue ?? []).flatMap { turn in
            (turn["items"]?.arrayValue ?? []).compactMap { item -> String? in
                guard item["is"]?.stringValue == "step", let id = item["id"]?.stringValue,
                    let state = item["state"]?.stringValue
                else { return nil }
                // A question is a card, not a step.
                if item["name"]?.stringValue == "ask_user", state != "failed" { return nil }
                return switch state {
                case "waits", "runs", "over": "\(id) on"
                case "stopped", "cut": "\(id) off"
                default: "\(id) \(state)"
                }
            }
        }
    }

    @Test("Text is counted as JavaScript counts it, and what does not fit is said instead of drawn")
    func appliesDeltas() throws {
        func json(_ text: String) throws -> JSONValue {
            try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
        }
        let value = try json(#"{"a":"👋🏽 hi","list":[1,2,3],"gone":1}"#)
        let ops = try json(
            #"[["t",["a"],5],["a",["a"],"!"],["p",["list"],1,1,[7,8]],["m",["list"],[3,0,1,2]],["d",["gone"]]]"#)
        #expect(try JSONDelta.apply(ops.arrayValue!, to: value) == json(#"{"a":"hi!","list":[3,1,7,8]}"#))
        for misfit in [
            #"[["a",["none"],"x"]]"#, #"[["s",["none","x"],1]]"#, #"[["p",["list"],2,5,[]]]"#, #"[["?",["a"],1]]"#,
            #"[["m",["list"],[9]]]"#, #"[["s",["list",7],1]]"#,
        ] {
            #expect(throws: JSONDelta.Misfit.self, "\(misfit)") {
                try JSONDelta.apply(json(misfit).arrayValue!, to: value)
            }
        }
    }
}

extension ServerMessage {
    fileprivate var seq: Int? {
        switch self {
        case .turn(_, _, let seq, _), .dock(_, _, let seq, _), .state(_, _, let seq, _): seq
        case .entryUpdated(_, _, let seq, _, _): seq
        default: nil
        }
    }
}
