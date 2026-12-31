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
            conversation.applyLiveEvent(.object(["type": .string("compaction_start"), "reason": .string(reason)]))
            return conversation
        }
        let itself = compacting("threshold")
        #expect(itself.state.isCompacting && !itself.canStop && !itself.isCompactingByHand)
        itself.handoff = [held("k1", "prompt")]
        #expect(itself.canStop)
        #expect(compacting("manual").canStop && compacting("manual").isCompactingByHand)
        #expect(!compacting("manual", id: "main").canStop)
    }

    private func held(_ key: String, _ mode: String) -> HandoffMessage {
        HandoffMessage(
            id: key, key: key, mode: mode, text: "hello", files: nil, sender: nil, intent: nil, details: nil,
            answers: nil, trigger: nil, quote: nil, createdAt: 0)
    }

    private func turn(from start: Double) -> ConversationState {
        ConversationState(running: true, streaming: true, turnStartedAt: start, model: nil, thinkingLevel: nil)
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
            conversation.applyState(turn(from: 1000))
            #expect(!conversation.sendStartsTurn)
            conversation.addSending(key: "k1", text: "and this", files: [], midTurn: mode)
            #expect(shown == ["k1"])
            #expect(conversation.outgoing.isEmpty)
            #expect(conversation.steers.count + conversation.queueing.count == 1)
            conversation.handoff = [held("k1", mode)]
            #expect(shown == ["k1"])
            conversation.handoff = []
            conversation.applyEntry(.user(ProjectedUserEntry(seq: 7, id: "u7", key: "k1", text: "and this")))
            #expect(shown.isEmpty)
        }
    }

    private let turnWithSteps: DisplayItem = .assistant(
        id: "a1",
        segments: [
            .text(id: "t1", markdown: "First the tests."),
            .process(
                id: "p1",
                steps: [
                    .tool(id: "c1", name: "bash", summary: "pnpm test", isError: false, output: "ok", isRunning: false)
                ]),
        ], toolImages: [], files: [:])

    @Test("A message sent while AI thinks or writes stands below what stays of that, and what comes next below it")
    func answerGivesWay() {
        let steer = SendingMessage(key: "k1", mode: "steer", text: "In blue", files: [], ownWords: true)
        func ids(_ draft: [TurnSegment], _ steers: [SendingMessage]) -> [String] {
            ChatRow.rows(items: [turnWithSteps], draft: draft, isGenerating: true, steers: steers).map(\.id)
        }
        let thought = TurnSegment.process(id: "d0", steps: [.thinking(id: "th", text: "Which one?")])
        let words = TurnSegment.text(id: "d1", markdown: "It could be")
        #expect(ids([thought], [steer]) == ["a1", "sending-k1", "live-next"])
        #expect(ids([thought, words], [steer]) == ["a1", "live-draft", "sending-k1", "live-next"])
        // A tool runs on: the message waits below it.
        let command = TurnSegment.process(
            id: "d0",
            steps: [.tool(id: "c2", name: "bash", summary: "rg", isError: false, output: nil, isRunning: true)])
        #expect(ids([command], [steer]) == ["a1", "sending-k1"])
        // Not for an assistant's message, nor to organize the conversation's memory.
        let peer = SendingMessage(
            key: "k2", mode: "steer", text: "Done", files: [],
            sender: QueuedSender(kind: "assistant", id: "biscuit", conversationId: "assistant_biscuit", name: "Biscuit")
        )
        let compact = SendingMessage(
            key: "k3", mode: "steer", text: "/compact keep the plan", files: [], ownWords: true)
        #expect(ids([thought], [peer, compact]).last == "sending-k3")
        // What is sent after that waits for it too.
        #expect(ids([thought], [compact, steer]).last == "sending-k1")
        #expect(ids([thought], [steer, compact]).last == "live-next")
    }

    @Test(
        "The part of a turn above the person's message does not fold when the message lands, nor when the turn is over")
    func steeredTurnStaysOpen() throws {
        let message = DisplayItem.user(id: "u2", text: "In blue", files: [], answers: [])
        let answer = DisplayItem.assistant(
            id: "a2", segments: [.text(id: "t2", markdown: "Blue it is.")], toolImages: [], files: [:])
        var steered = SteeredTurns()
        let words = SendingMessage(key: "k2", mode: "steer", text: "In blue", files: [], ownWords: true)
        steered.follow([turnWithSteps], isGenerating: true, steers: [words])
        steered.follow([turnWithSteps, message], isGenerating: true, steers: [])
        steered.follow([turnWithSteps, message, answer], isGenerating: false, steers: [])
        #expect(steered.turns == ["a1"])
        func folds(_ turns: Set<String>) -> Bool {
            let rows = ChatRow.rows(
                items: [turnWithSteps, message, answer], draft: [], isGenerating: false, steeredTurns: turns)
            guard case .assistant(_, _, _, _, _, _, let folded, _) = rows[0].kind else { return false }
            #expect(rows[0].staysOpen == turns.contains("a1"))
            return folded
        }
        #expect(!folds(steered.turns))
        #expect(folds([]))

        // One that waited for the end, or came after it, begins another turn: that one folds as ever.
        var over = SteeredTurns()
        over.follow([turnWithSteps], isGenerating: true, steers: [])
        over.follow([turnWithSteps, message], isGenerating: true, steers: [])
        #expect(over.turns.isEmpty)
    }

    @Test("Stop shows until the turn it was pressed for has ended; one that failed or ended no turn, until its answer")
    @MainActor
    func stoppingShowsUntilTheTurnEnds() {
        let conversation = ConversationViewModel(id: "main")
        conversation.applyState(turn(from: 1000))
        conversation.beginStopping()
        conversation.stopAnswered(failed: false)
        #expect(conversation.isStopping)
        conversation.applyState(.idle)
        #expect(!conversation.isStopping)

        conversation.applyState(turn(from: 2000))
        #expect(!conversation.isStopping)
        conversation.beginStopping()
        conversation.stopAnswered(failed: true)
        #expect(!conversation.isStopping)

        conversation.applyState(.idle)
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
                items: MessageParser.buildDisplayItems(from: [entry]), draft: [], isGenerating: false)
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

    @Test("ConversationReducer applies gooko_dock live event and preserves queue and notes across idle state")
    func reducesQueueLiveEventAndPreservesNotes() {
        var view = ConversationViewState.empty
        let event: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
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
            ]),
        ])

        let changes = ConversationReducer.applyLiveEventInPlace(event, to: &view)
        #expect(changes.dockChanged == true)
        #expect(view.draft.dock?.queue.count == 1)
        #expect(view.draft.dock?.queue.first?.text == "第二条排队")
        #expect(view.draft.dock?.notes.count == 1)
        #expect(view.draft.dock?.notes.first?.isAction == true)

        let afterIdle = ConversationReducer.applyState(.idle, to: view)
        #expect(afterIdle.draft.dock?.notes.count == 1)
        #expect(afterIdle.draft.dock?.queue.count == 1)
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
                conversation: "main", epoch: 1, seq: 0, entries: [], total: 0, state: .idle, draft: .empty,
                unsent: []))
        vm.addSending(key: "k1", text: "一", files: [])
        vm.applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([]),
                    "handoff": .array([
                        held("k1", "prompt", "一"), held("k2", "prompt", "二"), held("k3", "follow_up", "三"),
                    ]),
                    "notes": .array([]),
                    "attention": .array([]),
                    "notices": .array([]),
                ]),
            ]))
        #expect(vm.outgoing.map(\.key) == ["k1", "k2"])
        #expect(vm.handoff.filter { $0.mode != "prompt" }.map(\.asQueued.text) == ["三"])
        vm.applyState(.idle)
        #expect(vm.handoff.count == 3)

        // Stored: the first gives way, before the host takes it off its list.
        vm.applyEntry(.user(ProjectedUserEntry(seq: 7, id: "u7", key: "k1", text: "一")))
        #expect(vm.outgoing.map(\.key) == ["k2"])
        vm.applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([]), "handoff": .array([]), "notes": .array([]),
                    "attention": .array([]), "notices": .array([]),
                ]),
            ]))
        #expect(vm.handoff.isEmpty)
    }
}
