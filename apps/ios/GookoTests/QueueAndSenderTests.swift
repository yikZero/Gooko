import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Queue and Structured Input")
struct QueueAndSenderTests {
    private func decodeJSON(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    @Test("A message whose answer was lost goes again under its key; another one, or an answered one, does not")
    func retryKey() {
        var retry = RetryKey()
        retry.settle("commit", key: "k1", .notSent("offline"))
        #expect(retry.key(for: "commit") == nil)
        retry.settle("commit", key: "k1", .unknown("no answer"))
        #expect(retry.key(for: "commit") == "k1")
        #expect(retry.key(for: "push") == nil)
        retry.settle("commit", key: "k1", .notSent("offline"))
        #expect(retry.key(for: "commit") == "k1")
        retry.settle("commit", key: "k1", .duplicate)
        #expect(retry.key(for: "commit") == nil)
    }

    @Test("Opening other chats does not drop one with a message that may go again under its key")
    @MainActor
    func keepsWhatIsNotSaved() {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        func open(_ id: String) {
            app.subscribe(conversation: id)
            app.unsubscribe(conversation: id)
        }
        for id in ["lost", "read"] { open(id) }
        app.viewModel(for: "lost").sends.message.settle("ship it", key: "k1", .unknown("no answer"))
        app.viewModel(for: "read").sends.error = "gone"
        for index in 0...AppState.maxCachedViews { open("s-\(index)") }
        #expect(app.viewModel(for: "lost").sends.message.key(for: "ship it") == "k1")
        #expect(app.viewModel(for: "read").sends.error == nil)
    }

    @Test("A command whose answer never came is told to the person, as one refused or not sent is")
    func lostAnswerIsAFailure() {
        #expect(CommandAckResult.unknown("no answer").failure == "no answer")
        #expect(CommandAckResult.failed("refused").failure == "refused")
        #expect(CommandAckResult.notSent("offline").failure == "offline")
        #expect(CommandAckResult.accepted.failure == nil)
        #expect(CommandAckResult.duplicate.failure == nil)
    }

    @Test("A message the host holds for the next turn can be stopped, so a Stop that fails then is told too")
    @MainActor
    func stoppingWhatOnlyWaits() {
        let conversation = ConversationViewModel(id: "main")
        #expect(!conversation.canStop)
        conversation.handoff = [held("k1", "prompt")]
        #expect(conversation.canStop)
    }

    @Test(
        "A compaction after a turn offers no Stop, nor says so, while nobody waits on it; one the person asked for does"
    )
    @MainActor
    func compactionByItself() {
        func compacting(_ reason: String, id: String = "s1") -> ConversationViewModel {
            let conversation = ConversationViewModel(id: id)
            conversation.tell(.at(.organizing(reason: reason), id: nil))
            return conversation
        }
        let itself = compacting("threshold")
        #expect(itself.isOrganizing && !itself.isAtWork && !itself.canStop && !itself.isOrganizingByHand)
        itself.handoff = [held("k1", "prompt")]
        #expect(itself.canStop)
        #expect(compacting("manual").canStop && compacting("manual").isOrganizingByHand)
        #expect(!compacting("manual", id: "main").canStop)
    }

    private func held(_ key: String, _ mode: String) -> HandoffMessage {
        HandoffMessage(
            id: key, key: key, mode: mode, text: "hello", files: nil, sender: nil, intent: nil, details: nil,
            answers: nil, trigger: nil, quote: nil, createdAt: 0)
    }

    @Test(
        "A message sent behind a turn shows at once, in the dock or at the tail, and once: listed by the host, or stored"
    )
    @MainActor
    func sentBehindATurnShowsOnce() {
        for mode in ["follow_up", "steer"] {
            let conversation = ConversationViewModel(id: "main")
            var shown: [String] {
                mode == "steer" ? conversation.steers.map(\.key) : conversation.queueing.map(\.id)
            }
            conversation.tell(.at(id: "u1"))
            #expect(!conversation.sendStartsTurn)
            conversation.addSending(key: "k1", text: "and this", files: [], midTurn: mode)
            #expect(shown == ["k1"])
            #expect(conversation.outgoing.isEmpty)
            #expect(conversation.steers.count + conversation.queueing.count == 1)
            conversation.handoff = [held("k1", mode)]
            #expect(shown == ["k1"])
            conversation.handoff = []
            conversation.tell(.user(ProjectedUserEntry(seq: 7, id: "u7", key: "k1", text: "and this")))
            #expect(shown.isEmpty)
        }
    }

    private func turnWithSteps(_ id: String = "a1", reply: TurnReply? = nil) -> DisplayItem {
        .assistant(
            id: id,
            segments: [
                .text(id: "t1", markdown: "First the tests."),
                .process(
                    id: "p1",
                    steps: [
                        .tool(
                            id: "c1", name: "bash", summary: "pnpm test", isError: false, output: "ok", isRunning: false
                        )
                    ]),
            ], toolImages: [], files: [:],
            facts: TurnFacts(turn: "u1", reply: reply ?? TurnReply(from: "t1", done: false), lastSeq: 4))
    }

    @Test("A message sent while AI thinks or writes stands below what stays of that, and what comes next below it")
    func answerGivesWay() {
        let steer = SendingMessage(key: "k1", mode: "steer", text: "In blue", files: [], ownWords: true)
        func rows(_ live: LiveTurn, _ steers: [SendingMessage]) -> [ChatRow] {
            ChatRow.rows(items: [turnWithSteps()], live: live, steers: steers)
        }
        func ids(_ live: LiveTurn, _ steers: [SendingMessage]) -> [String] { rows(live, steers).map(\.id) }
        let thinks = LiveTurn.at(.thinking(part: "th"), id: "u1", writes: [.thought("Which one?")])
        let writes = LiveTurn.at(.saying(part: "p"), id: "u1", writes: [.thought("Which one?"), .said("It could be")])
        #expect(ids(thinks, [steer]) == ["a1", "sending-k1", "live-next"])
        #expect(ids(writes, [steer]) == ["a1", "sending-k1", "live-next"])
        // The words written so far stay, the thought that is broken off does not; the turn above says no more what it does.
        func said(_ row: ChatRow) -> [String] {
            guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind else { return [] }
            return segments.compactMap { if case .text(_, let markdown) = $0 { markdown } else { nil } }
        }
        #expect(said(rows(writes, [steer])[0]) == ["First the tests.", "It could be"])
        #expect(rows(writes, [steer])[0].work == nil && rows(writes, [steer])[2].work != nil)
        // A tool runs on: the message waits below it.
        let runs = LiveTurn.working("c2", id: "u1")
        #expect(ids(runs, [steer]) == ["a1", "sending-k1"] && rows(runs, [steer])[0].work != nil)
        // Not for an assistant's message, nor to organize the conversation's memory.
        let peer = SendingMessage(
            key: "k2", mode: "steer", text: "Done", files: [],
            sender: QueuedSender(kind: "assistant", id: "biscuit", conversationId: "assistant_biscuit", name: "Biscuit")
        )
        let compact = SendingMessage(
            key: "k3", mode: "steer", text: "/compact keep the plan", files: [], ownWords: true)
        #expect(ids(thinks, [peer, compact]).last == "sending-k3")
        // What is sent after that waits for it too.
        #expect(ids(thinks, [compact, steer]).last == "sending-k1")
        #expect(ids(thinks, [steer, compact]).last == "live-next")
    }

    @Test("The part of a turn above its person's message folds with the run, not when the message lands")
    func steeredTurnStaysOpen() {
        let message = DisplayItem.user(id: "u2", text: "In blue", files: [], answers: [])
        func answer(done: Bool) -> DisplayItem {
            .assistant(
                id: "a2", segments: [.text(id: "t2", markdown: "Blue it is.")], toolImages: [], files: [:],
                facts: TurnFacts(turn: "u2", reply: TurnReply(from: "t2", done: done), lastSeq: 6))
        }
        func folds(_ first: DisplayItem, _ live: LiveTurn?, done: Bool = false) -> Bool {
            let rows = ChatRow.rows(items: [first, message, answer(done: done)], live: live)
            guard case .assistant(_, _, _, _, _, _, let folded, _) = rows[0].kind else { return false }
            return folded
        }
        let goesOn = LiveTurn.at(id: "u2", after: 1)
        #expect(!folds(turnWithSteps(), goesOn))
        #expect(folds(turnWithSteps(), nil, done: true))
        // One that had its answer was over before they wrote, and so was one of another run.
        #expect(folds(turnWithSteps(reply: TurnReply(from: "t1", done: true)), goesOn))
        #expect(folds(turnWithSteps(), .at(id: "u2", after: 5)))
    }

    @Test("Stop shows until the turn it was pressed for has ended; one that failed or ended no turn, until its answer")
    @MainActor
    func stoppingShowsUntilTheTurnEnds() {
        let conversation = ConversationViewModel(id: "main")
        conversation.tell(.at(id: "u1"))
        conversation.beginStopping()
        conversation.stopAnswered(failed: false)
        #expect(conversation.isStopping)
        conversation.tell(nil)
        #expect(!conversation.isStopping)

        conversation.tell(.at(id: "u2"))
        #expect(!conversation.isStopping)
        conversation.beginStopping()
        conversation.stopAnswered(failed: true)
        #expect(!conversation.isStopping)

        conversation.tell(nil)
        conversation.beginStopping()
        #expect(conversation.isStopping)
        conversation.stopAnswered(failed: false)
        #expect(!conversation.isStopping)
    }

    @Test("The same words sent once the conversation has moved on are a new message, not the lost one again")
    func retryKeyOfWordsSentAgainAndAgain() {
        var retry = RetryKey()
        retry.settle("continue", after: 10, key: "k1", .unknown("no answer"))
        #expect(retry.key(for: "continue", after: 10) == "k1")
        #expect(retry.key(for: "continue", after: 14) == nil)
    }

    @Test("MessageParser projects peer metadata and structured answers directly from v11 ProjectedUserEntry")
    func parsesStructuredPeerEntryAndAnswers() throws {
        let peerEntry = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 1,
                id: "u-peer",
                text: "帮我看下这个构建",
                peer: ProjectedPeer(id: "biscuit", conversationId: "assistant_biscuit", name: "饼干")
            ))
        let peerItems = MessageParser.buildDisplayItems(from: [peerEntry])
        #expect(peerItems.count == 1)
        guard case .user(_, let text, _, let answers, let sender, _, _, _) = peerItems[0] else {
            Issue.record("Expected .user item")
            return
        }
        #expect(sender?.id == "biscuit")
        #expect(sender?.name == "饼干")
        #expect(text == "帮我看下这个构建")
        #expect(answers.isEmpty)

        let answerEntry = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 2,
                id: "u-ans",
                text: "已回复 方案：立即发布",
                answers: [AnsweredItem(header: "方案", question: "何时发布？", answer: "立即发布", skipped: false)]
            ))
        let answerItems = MessageParser.buildDisplayItems(from: [answerEntry])
        #expect(answerItems.count == 1)
        guard case .user(_, _, _, let projectedAnswers, let ansSender, _, _, _) = answerItems[0] else {
            Issue.record("Expected .user item for answer")
            return
        }
        #expect(ansSender == nil)
        #expect(projectedAnswers.count == 1)
        #expect(projectedAnswers[0].answer == "立即发布")
    }

    @Test("The person's words an assistant handed on fold into the line over its brief, which has their files")
    @MainActor
    func handedOnWordsFoldOverTheBrief() throws {
        func row(said: [String]?, files: [FileObject] = []) throws -> ChatRow {
            let entry = ProjectedEntry.user(
                ProjectedUserEntry(
                    seq: 4, id: "u-said", text: "Fix the save button", files: files,
                    peer: ProjectedPeer(id: "biscuit", conversationId: "assistant_biscuit", name: "饼干"), said: said))
            let rows = ChatRow.rows(
                items: MessageParser.buildDisplayItems(from: [entry]))
            #expect(rows.count == 1)
            return try #require(rows.first)
        }
        func layout(_ row: ChatRow, open: Bool) -> ChatRowLayout {
            ChatRowLayoutEngine.layout(
                row,
                context: ChatLayoutContext(
                    width: 393, palette: .resolve(.current), expanded: open ? [ChatRow.saidKey(row.id)] : []))
        }
        func bubbles(_ layout: ChatRowLayout) -> [String] {
            layout.nodes.compactMap { node in
                guard case .text(_, let text) = node, text.role != .label else { return nil }
                return text.attributed.string
            }
        }
        let shot = FileObject(id: "f1", name: "shot.png", mediaType: "image/png", size: 10)
        let both = try row(said: ["It does nothing", "Leave the styles"], files: [shot])
        #expect(both.expansionKeys.contains(ChatRow.saidKey(both.id)))
        #expect(bubbles(layout(both, open: false)) == ["Fix the save button"])
        let open = layout(both, open: true)
        #expect(bubbles(open) == ["It does nothing", "Leave the styles", "Fix the save button"])
        // Pressed, each is copied as the person's own, never as the brief.
        #expect(open.regions.map(\.text) == ["It does nothing", "Leave the styles"])

        // With files sent without a word, or nothing, there is nothing to open.
        for said in [[], nil] as [[String]?] {
            let row = try row(said: said, files: [shot])
            #expect(!row.expansionKeys.contains(ChatRow.saidKey(row.id)))
        }
    }

    @Test("A sender comes only from server peer field: a body prefix without peer stays plain owner text")
    func untaggedPrefixIsText() throws {
        let plainEntry = ProjectedEntry.user(
            ProjectedUserEntry(seq: 3, id: "u-plain", text: "[From assistant Gooko]\n检查日志"))
        let items = MessageParser.buildDisplayItems(from: [plainEntry])
        #expect(items.count == 1)
        guard case .user(_, let body, _, _, let sender, _, _, _) = items[0] else {
            Issue.record("Expected .user item")
            return
        }
        #expect(sender == nil)
        #expect(body == "[From assistant Gooko]\n检查日志")
    }

    @Test("The docked queue and notes stay as the turn ends")
    @MainActor
    func dockedQueueAndNotes() throws {
        let store = ConversationViewModel(id: "main")
        store.tell(.at())
        let event: JSONValue = .object([
            "queue": .array([
                .object([
                    "id": .string("q-1"),
                    "mode": .string("follow_up"),
                    "text": .string("第二条排队"),
                    "createdAt": .number(1000),
                ])
            ]),
            "handoff": .array([]),
            "notes": .array([
                .object([
                    "id": .number(7),
                    "subject": .string("sess-1"),
                    "text": .string("Session 完成了"),
                    "priority": .string("action"),
                    "createdAt": .number(1001),
                ])
            ]),
            "attention": .array([]),
            "notices": .array([]),
        ])

        try store.applyDock(frame: event.decoded(as: Dock.self))
        for turnIsOver in [false, true] {
            if turnIsOver { store.tell(nil) }
            #expect(store.queuedMessages.map(\.text) == ["第二条排队"])
            #expect(store.pendingNotes.map(\.isAction) == [true])
        }
    }

    @Test(
        "What the host holds shows once: a turn's at the tail until stored, one that will queue in the dock, both kept across idle state"
    )
    @MainActor
    func handoffShowsWaitingOnce() throws {
        func held(_ key: String, _ mode: String, _ text: String) -> JSONValue {
            .object([
                "id": .string(key), "key": .string(key), "mode": .string(mode),
                "text": .string(text), "createdAt": .number(1000),
            ])
        }
        let vm = ConversationViewModel(id: "main")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "main", epoch: 1, seq: 0, entries: [], total: 0, state: .idle,
                unsent: []))
        vm.addSending(key: "k1", text: "一", files: [])
        try vm.applyDock(
            frame: JSONValue.object([
                "queue": .array([]),
                "handoff": .array([
                    held("k1", "prompt", "一"), held("k2", "prompt", "二"), held("k3", "follow_up", "三"),
                ]),
                "notes": .array([]),
                "attention": .array([]),
                "notices": .array([]),
            ])
            .decoded(as: Dock.self))
        #expect(vm.outgoing.map(\.key) == ["k1", "k2"])
        #expect(vm.handoff.filter { $0.mode != "prompt" }.map(\.asQueued.text) == ["三"])
        vm.tell(nil)
        #expect(vm.handoff.count == 3)

        // Stored: the first gives way, before the host takes it off its list.
        vm.tell(.user(ProjectedUserEntry(seq: 7, id: "u7", key: "k1", text: "一")))
        #expect(vm.outgoing.map(\.key) == ["k2"])
        try vm.applyDock(
            frame: JSONValue.object([
                "queue": .array([]), "handoff": .array([]), "notes": .array([]),
                "attention": .array([]), "notices": .array([]),
            ])
            .decoded(as: Dock.self))
        #expect(vm.handoff.isEmpty)
    }
}
