import Foundation
import Observation
import Testing

@testable import Gooko

/// Who is told of what while an answer is written. The words come many times a second: only the list of messages goes by
/// them. Were the page told too, its title, composer and bars would all be worked out again each time.
@Suite("What the page of a chat is told of")
@MainActor
struct ChatPageWatchTests {
    /// Whether `change` tells a reader of `read`.
    private func tells(_ read: () -> Void, _ change: () -> Void) -> Bool {
        final class Flag: @unchecked Sendable { var isSet = false }
        let told = Flag()
        withObservationTracking(read) { told.isSet = true }
        change()
        return told.isSet
    }

    private func open() -> (chat: ConversationViewModel, page: ChatView) {
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil))
        return (
            app.viewModel(for: "s-1"),
            ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
        )
    }

    private func snapshot(_ turn: LiveTurn?) -> SnapshotPayload {
        SnapshotPayload(
            conversation: "s-1", epoch: 1, seq: 1, entries: [], total: 0, state: .idle, turn: turn?.wire, unsent: [])
    }

    private func write(_ chat: ConversationViewModel) {
        chat.write(" more")
        chat.flushWords()
    }

    @Test("More words of an answer are told to the list, not to the page, also once Stop was pressed")
    func wordsAreNotToldToThePage() {
        let (chat, page) = open()
        chat.applySnapshot(snapshot(.saying("One")))
        for stops in [false, true] {
            if stops {
                // And with a message in the dock.
                chat.addSending(key: "k1", text: "and this", files: [], midTurn: "follow_up")
                chat.beginStopping()
            }
            #expect(tells({ _ = chat.turn }, { write(chat) }))
            #expect(!tells({ _ = page.body }, { write(chat) }))
        }
        #expect(chat.turn?.parts.first?.text == "One more more more more")
    }

    /// One after the other, many times in a turn: each of them was the whole page again.
    @Test("What the turn is at step by step, what a command prints and what is stored of it are not told to the page")
    func stepsAreNotToldToThePage() throws {
        let (chat, page) = open()
        let calls = ["c1", "c2"].map {
            AssistantPart.toolCall(
                callId: $0, name: "bash", args: .object(["command": .string("make")]), step: .unlabeled("bash"))
        }
        let said = ProjectedEntry.assistant(ProjectedAssistantEntry(seq: 1, id: "a", parts: calls, turn: "t"))
        let result = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(seq: 2, id: "r", callId: "c1", toolName: "bash", isError: false))
        chat.applySnapshot(snapshot(.at(.working(calls: ["c1", "c2"]), runs: ["c1", "c2"])))
        chat.tell(.at(.working(calls: ["c1", "c2"]), runs: ["c1", "c2"]), [said])
        let steps: [(String, LiveTurn, [ProjectedEntry])] = [
            ("a command prints", .at(.working(calls: ["c1", "c2"]), runs: ["c1", "c2"], tail: "one"), []),
            ("and more", .at(.working(calls: ["c1", "c2"]), runs: ["c1", "c2"], tail: "one\ntwo"), []),
            ("one is done", .working("c2"), [result]),
            ("a thought", .at(.thinking(part: "p")), []),
            ("a step is written", .at(.writing(callId: "c3", name: "bash", step: nil)), []),
            ("words", .saying("One"), []),
        ]
        for (name, turn, entries) in steps {
            let before = chat.displayItems
            #expect(!tells({ _ = page.body }, { chat.tell(turn, entries) }), "\(name)")
            #expect(chat.turn == turn)
            if entries.isEmpty { #expect(chat.displayItems.count == before.count) }
        }
    }

    /// The button to send a message again is there while the composer holds that message, which the page is not to follow.
    @Test("Typing under a message that was not sent is not told to the page")
    func typingIsNotTold() {
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil))
        let chat = app.viewModel(for: "s-1")
        let page = ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
        chat.applySnapshot(snapshot(nil))
        chat.sends.error = "No room"
        #expect(!tells({ _ = page.body }, { app.draftStore.setText("a", for: "s-1") }))
    }

    /// Each by itself: what the page does not show today it may show tomorrow.
    @Test("No state of a chat is told anew for more words")
    func statesAreNotTold() {
        let states: [(String, (ConversationViewModel) -> Any)] = [
            ("isAtWork", { $0.isAtWork }), ("isAnswered", { $0.isAnswered }), ("isOrganizing", { $0.isOrganizing }),
            ("isQueued", { $0.isQueued }), ("canStop", { $0.canStop }), ("isStopping", { $0.isStopping }),
            ("isOrganizingByHand", { $0.isOrganizingByHand }), ("tail", { $0.tail }),
            ("wasStoppedHere", { $0.wasStoppedHere }),
            ("sendStartsTurn", { $0.sendStartsTurn }), ("outgoing", { $0.outgoing }), ("steers", { $0.steers }),
            ("followUps", { $0.followUps }), ("queueing", { $0.queueing }),
        ]
        let (chat, _) = open()
        chat.tell(.saying("One"))
        for (name, read) in states {
            #expect(!tells({ _ = read(chat) }, { write(chat) }), "\(name)")
        }
    }

    @Test("What the turn is at is told to the page, by a frame as by a snapshot after a reconnect")
    func stagesAreTold() {
        let (chat, page) = open()
        let stages: [LiveTurn?] = [
            .at(.starting(queued: true), id: nil), .at(id: "t"), .at(.stopping), nil,
            .at(.organizing(reason: "manual"), id: nil), .saying("Two", id: "u"),
            .at(.closing(answered: true), id: "u"),
        ]
        for (at, stage) in stages.enumerated() {
            #expect(tells({ _ = page.body }, { chat.tell(stage) }), "\(at)")
            #expect(chat.turn == stage)
        }
        for turn in [LiveTurn.saying("Three", id: "v"), nil] {
            #expect(tells({ _ = page.body }, { chat.applySnapshot(snapshot(turn)) }))
            #expect(chat.isAtWork == (turn != nil) && chat.canStop == (turn != nil))
        }
    }
}
