import Foundation
import Testing
@testable import Gooko

@Suite("ConversationReducer")
struct ConversationReducerTests {
    private func decodeJSON(_ raw: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
    }

    @Test("Detects epoch change and seq gap for automatic snapshot resubscription")
    func detectsSeqGapAndEpochChange() {
        let cursor = ConversationCursor(epoch: 2, seq: 10)
        #expect(ConversationReducer.requiresResubscribe(cursor: nil, epoch: 2, seq: 11) == true)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 2, seq: 11) == false)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 2, seq: 12) == true)
        #expect(ConversationReducer.requiresResubscribe(cursor: cursor, epoch: 3, seq: 11) == true)
    }

    @Test("Transport applies a snapshot before the next consecutive live entry")
    @MainActor
    func appliesSnapshotBeforeLiveEntry() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let vm = app.viewModel(for: "main")
        app.subscribe(conversation: "main")
        let first = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "first"))
        let second = ProjectedEntry.user(ProjectedUserEntry(seq: 2, id: "u2", text: "second"))
        await app.handleTransportEvent(
            .message(
                .snapshot(
                    SnapshotPayload(
                        conversation: "main", epoch: 1, seq: 1, entries: [first], total: 1, state: .idle,
                        unsent: []
                    ))))
        await app.handleTransportEvent(
            .message(.turn(conversation: "main", epoch: 1, seq: 2, TurnChange(now: 1, entries: [second]))))
        #expect(vm.loaded)
        #expect(vm.earliestSeq == 1)
        #expect(vm.latestSeq == 2)
        #expect(vm.displayItems.count == 2)
    }

    @Test("An open conversation that leaves the list keeps its name: a finished task to write in, an assistant to read")
    @MainActor
    func leavingTheList() async {
        func conv(_ id: String, _ kind: String) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko", setup: "ready",
                setupStage: nil, error: nil, running: true, createdAt: 0, extraDirs: [], workspaces: nil, model: nil,
                unread: false, unsentMessage: nil, updatedAt: 0, preview: nil, lastClientDeviceId: nil, pr: nil)
        }
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await app.handleTransportEvent(
            .message(.conversations([conv("s-1", "session"), conv("pip", "assistant"), conv("s-2", "session")])))
        app.subscribe(conversation: "s-1")
        app.subscribe(conversation: "pip")
        await app.handleTransportEvent(.message(.conversations([])))
        let task = app.viewModel(for: "s-1").info
        #expect(task?.title == "s-1")
        #expect(task?.running == false)
        #expect(task?.isReadOnly == false)
        #expect(app.viewModel(for: "pip").info?.isReadOnly == true)
        // Not open: nothing to keep.
        #expect(app.viewModel(for: "s-2").info == nil)
        // Renamed while it is not in the list: no snapshot comes for it.
        app.renamed(conversation: "s-1", to: "Fix the export")
        #expect(app.viewModel(for: "s-1").info?.title == "Fix the export")
    }

    @Test("Unpairing this device does not show the server's \"revoked\" close as an error")
    @MainActor
    func ownRevokeIsNotAnError() async {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await app.forceRepair()
        await app.handleTransportEvent(.statusChanged(.revoked))
        #expect(app.connectionStatus == .unpaired)
    }

    @Test(
        "What is stored and what changes in the turn come in one frame, and a frame that does not fit changes nothing")
    func oneFrame() throws {
        var view = ConversationViewState.empty
        func apply(_ ops: [JSONValue], _ entries: [ProjectedEntry] = []) throws {
            view = try ConversationReducer.applyTurn(TurnChange(now: 1, entries: entries, ops: ops), to: view)
        }
        try apply([.array(["r", LiveTurn.saying("Hel", id: "u1").wire])])
        let text = JSONValue.array(["answer", "parts", .number(0), "text"])
        try apply([.array(["a", text, "lo"])])
        #expect(LiveTurn(wire: view.turn)?.parts == [.said("Hello")])
        // What it ran is stored: the words being written stay.
        try apply([], [.toolResult(ProjectedToolResultEntry(seq: 1, id: "tr1", callId: "c1", output: "ok"))])
        #expect(LiveTurn(wire: view.turn)?.parts == [.said("Hello")] && view.total == 1)
        // They are stored, and no longer written, at once.
        let said = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "Hello", id: "p")]))
        try apply([.array(["r", LiveTurn.at(id: "u1").wire])], [said])
        #expect(LiveTurn(wire: view.turn)?.parts.isEmpty == true && view.entries.count == 2)
        // One before it was lost: nothing is taken of this one, neither the entry nor the change.
        let before = view
        let next = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 3, id: "a2", parts: [.text(text: "More", id: "q")]))
        #expect(throws: (any Error).self) { try apply([.array(["a", text, "x"])], [next]) }
        #expect(view == before)
        try apply([.array(["r", .null])])
        #expect(view.turn == nil)
    }

    @Test("An app that lost a frame asks for the whole again, and has what was said once")
    @MainActor
    func lostFrame() async {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let vm = app.viewModel(for: "main")
        app.subscribe(conversation: "main")
        let asked = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))
        func snapshot(_ seq: Int, _ text: String) -> ServerMessage {
            .snapshot(
                SnapshotPayload(
                    conversation: "main", epoch: 1, seq: seq, entries: [asked], total: 1, state: .idle,
                    turn: LiveTurn.saying(text, id: "u1").wire, unsent: []))
        }
        func more(_ seq: Int, _ text: String) -> ServerMessage {
            .turn(
                conversation: "main", epoch: 1, seq: seq,
                TurnChange(
                    now: 1, ops: [.array(["a", .array(["answer", "parts", .number(0), "text"]), .string(text)])]))
        }
        await app.handleTransportEvent(.message(snapshot(1, "One")))
        await app.handleTransportEvent(.message(more(2, " two")))
        // " three" is lost: what comes after it is not put behind the wrong words.
        await app.handleTransportEvent(.message(more(4, " four")))
        vm.flushWords()
        #expect(vm.turn?.parts.first?.text == "One two")
        await app.handleTransportEvent(.message(snapshot(4, "One two three four")))
        await app.handleTransportEvent(.message(more(5, " five")))
        vm.flushWords()
        #expect(vm.turn?.parts.first?.text == "One two three four five")
    }

    @Test("Prepends history while deduplicating overlapping sequence numbers")
    func deduplicatesHistory() throws {
        var view = ConversationViewState.empty
        let e2 = ProjectedEntry.user(ProjectedUserEntry(seq: 2, id: "2", text: "two"))
        let e3 = ProjectedEntry.user(ProjectedUserEntry(seq: 3, id: "3", text: "three"))
        let e1 = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "1", text: "one"))
        view.entries = [e2, e3]

        view = ConversationReducer.prependHistory([e1, e2], to: view)
        #expect(view.entries.map(\.seq) == [1, 2, 3])
    }

    @Test("A history page is applied only when it ends right before the loaded window")
    func historyPageMustJoin() throws {
        let page = [3, 4, 5].map { ProjectedEntry.user(ProjectedUserEntry(seq: $0, id: "u\($0)", text: "m")) }
        #expect(ConversationReducer.historyJoins(page, earliestSeq: 6))
        // Asked for before a resubscribe moved the window to 9...: applying it would leave 6...8 missing for good.
        #expect(!ConversationReducer.historyJoins(page, earliestSeq: 9))
        #expect(!ConversationReducer.historyJoins([], earliestSeq: 6))
        #expect(!ConversationReducer.historyJoins(page, earliestSeq: nil))
    }

    @Test("Resubscribe snapshot keeps paged-in older history only when it overlaps the snapshot")
    func snapshotPreservesOverlappingHistory() throws {
        func entry(_ seq: Int) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: "\(seq)", text: "m"))
        }
        func snapshot(_ seqs: [Int]) -> SnapshotPayload {
            SnapshotPayload(
                conversation: "c", epoch: 1, seq: 0, entries: seqs.map(entry), total: 10,
                state: .idle, unsent: []
            )
        }
        var previous = ConversationReducer.applySnapshot(snapshot([4, 5, 6]))
        previous = ConversationReducer.prependHistory([entry(1), entry(2), entry(3)], to: previous)

        let overlapping = ConversationReducer.applySnapshot(snapshot([5, 6, 7]), preserving: previous)
        #expect(overlapping.entries.map(\.seq) == [1, 2, 3, 4, 5, 6, 7])

        // A gap (entries 7...8 never seen) must not be papered over.
        let gapped = ConversationReducer.applySnapshot(snapshot([8, 9]), preserving: previous)
        #expect(gapped.entries.map(\.seq) == [8, 9])

        let fresh = ConversationReducer.applySnapshot(snapshot([5, 6]), preserving: .empty)
        #expect(fresh.entries.map(\.seq) == [5, 6])
    }

    @Test("A snapshot still lands when a cached history page is applied while it is being parsed")
    @MainActor
    func snapshotSurvivesConcurrentHistoryPage() async throws {
        func entry(_ seq: Int, padding: Int = 0) -> ProjectedEntry {
            let text = String(repeating: "正文 **bold** `code`\n", count: padding)
            return .user(ProjectedUserEntry(seq: seq, id: "e\(seq)", text: "\(seq) \(text)"))
        }
        // The page is tiny and the snapshot heavy, so the page's parse always finishes first.
        let snapshot = SnapshotPayload(
            conversation: "c", epoch: 1, seq: 0, entries: (60...400).map { entry($0, padding: 200) },
            total: 400, state: .idle, turn: LiveTurn.saying("…").wire, unsent: []
        )
        let page = [entry(49)]

        for pageFirst in [true, false] {
            let vm = ConversationViewModel(id: "c")
            await vm.applyCachedSnapshot(
                CachedHistorySlice(epoch: 1, total: 100, entries: (50...100).map { entry($0) }))
            #expect(vm.isFromCache)

            // Like AppState: a snapshot that reports "not applied" is requested again.
            let applySnapshot = { while await !vm.applySnapshotOffMain(snapshot) {} }
            let first = Task { pageFirst ? await vm.prependHistoryOffMain(page) : await applySnapshot() }
            await Task.yield()
            let second = Task { pageFirst ? await applySnapshot() : await vm.prependHistoryOffMain(page) }
            await first.value
            await second.value

            #expect(!vm.isFromCache)
            #expect(vm.latestSeq == 400)
            #expect(vm.earliestSeq == 49)
            #expect(vm.isAtWork)
            #expect(vm.displayItems.count == 352)
        }

        // A live entry that lands during the parse is not a newer snapshot either: the caller must ask again.
        let vm = ConversationViewModel(id: "c")
        await vm.applyCachedSnapshot(
            CachedHistorySlice(epoch: 1, total: 100, entries: (50...100).map { entry($0) }))
        // Immediate: it runs right here up to its parse off the main actor, and the entry is applied before the main
        // actor is given up, so the parse cannot end first however busy the machine is (a yield left room for that).
        let overtaken = Task.immediate { await vm.applySnapshotOffMain(snapshot) }
        vm.tell(entry(101))
        #expect(await overtaken.value == false)
    }

    @Test(
        "The answer being written stays as what it writes ends, and is the same row with the same words once it is stored"
    )
    @MainActor
    func answerIsStoredInPlace() {
        let vm = ConversationViewModel(id: "main")
        func rows() -> [ChatRow] { ChatRow.rows(items: vm.displayItems, live: vm.isAtWork ? vm.turn : nil) }
        vm.tell(.saying("你好，这是完整回复", id: "u1"), [.user(ProjectedUserEntry(seq: 1, id: "u1", text: "hi"))])
        let written = rows()
        #expect(written.map(\.id) == ["u1", "turn:u1"])
        vm.tell(
            .at(.closing(answered: true), id: "u1"),
            [
                .assistant(
                    ProjectedAssistantEntry(
                        seq: 2, id: "a1", parts: [.text(text: "你好，这是完整回复", id: "p")], turn: "u1",
                        reply: TurnReply(from: "p", done: true)))
            ])
        #expect(rows().map(\.id) == ["u1", "turn:u1"] && rows().last?.copyableText == "你好，这是完整回复")
        vm.tell(nil)
        #expect(rows().map(\.id) == ["u1", "turn:u1"])
    }

    @Test(
        "A message on its way shows at the tail until it is stored; older history or another with its words don't count"
    )
    @MainActor
    func sendingMessageGivesWayToStoredOne() throws {
        func user(_ seq: Int, _ id: String, _ text: String, key: String? = nil) -> ProjectedEntry {
            .user(ProjectedUserEntry(seq: seq, id: id, key: key, text: text))
        }
        func reply(_ seq: Int, _ id: String) -> ProjectedEntry {
            .assistant(ProjectedAssistantEntry(seq: seq, id: id, parts: [.text(text: "好")]))
        }
        func snapshot(_ entries: [ProjectedEntry]) -> SnapshotPayload {
            SnapshotPayload(
                conversation: "main", epoch: 1, seq: entries.last?.seq ?? 0, entries: entries, total: entries.count,
                state: .idle, unsent: [])
        }
        let vm = ConversationViewModel(id: "main")
        vm.applySnapshot(snapshot([user(5, "u5", "早"), reply(6, "a6")]))
        vm.addSending(key: "k1", text: "在吗", files: [])
        let rows = ChatRow.rows(items: vm.displayItems, sending: vm.outgoing)
        #expect(rows.map(\.id) == ["u5", "a6", "sending-k1"])

        // Older history arriving above is not it.
        vm.applySnapshot(
            snapshot([user(3, "u3", "更早"), reply(4, "a4"), user(5, "u5", "早"), reply(6, "a6")]))
        #expect(vm.outgoing.count == 1)

        // The same words, sent from another device: that is not it either.
        vm.applySnapshot(snapshot([user(5, "u5", "早"), reply(6, "a6"), user(7, "u7", "在吗", key: "k0")]))
        #expect(vm.outgoing.count == 1)

        // Stored, even with the reply already after it (a reconnect snapshot): it gives way.
        vm.applySnapshot(
            snapshot([user(5, "u5", "早"), reply(6, "a6"), user(7, "u7", "在吗", key: "k1"), reply(8, "a8")]))
        #expect(vm.outgoing.isEmpty)
        #expect(
            ChatRow.rows(items: vm.displayItems, sending: vm.outgoing).last?.id
                == "a8")

        // In an older window it is not drawn.
        vm.removeSending(key: "k1")
        vm.addSending(key: "k2", text: "再来", files: [])
        #expect(
            ChatRow.rows(
                items: vm.displayItems, atLatest: false, sending: vm.outgoing
            ).last?.id == "a8")
        vm.removeSending(key: "k2")
        #expect(vm.sending.isEmpty)
    }

    @Test("A turn that goes on after the conversation was opened anew takes no step of the turn before it")
    @MainActor
    func turnWokenUnseenKeepsToItself() {
        func reply(_ seq: Int, _ turn: String) -> ProjectedEntry {
            .assistant(
                ProjectedAssistantEntry(seq: seq, id: "a\(seq)", parts: [.text(text: "好", id: "p\(seq)")], turn: turn))
        }
        // Organized by itself after its answer, then woken by something nobody is shown.
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "在吗")), reply(2, "u1"),
            .compaction(ProjectedCompactionEntry(seq: 3, id: "c3", summary: "要点")), .hidden(seq: 4, id: "h4"),
            reply(5, "h4"),
        ]
        func opened(_ entries: [ProjectedEntry]) -> ConversationViewModel {
            let vm = ConversationViewModel(id: "main")
            vm.applySnapshot(
                SnapshotPayload(
                    conversation: "main", epoch: 1, seq: 5, entries: entries, total: entries.count, state: .idle,
                    unsent: []))
            return vm
        }
        let vm = opened(entries)
        vm.tell(reply(6, "h4"))
        #expect(vm.displayItems.map(\.id) == ["u1", "turn:u1", "turn:h4"])
        #expect(vm.displayItems == opened(entries + [reply(6, "h4")]).displayItems)
    }

    @Test("Memory being organized is told of the turn, and why it could not be stays until it is read")
    @MainActor
    func tracksCompactionLifecycle() {
        let vm = ConversationViewModel(id: "main")
        vm.tell(.at(.organizing(reason: "overflow"), id: "u1"))
        #expect(vm.isOrganizing && vm.isAtWork && vm.canStop && !vm.isOrganizingByHand)
        // Outside of a turn it is no work of one, and only what its person asked for is theirs to stop.
        vm.tell(.at(.organizing(reason: "threshold"), id: nil))
        #expect(vm.isOrganizing && !vm.isAtWork && !vm.canStop)

        vm.tell(nil)
        vm.applyState(
            ConversationState(
                organizeFailed: .init(at: 5, message: "model timeout"), model: nil, thinkingLevel: nil))
        #expect(!vm.isOrganizing && vm.compactionError == "model timeout")
        vm.dismissCompactionError()
        #expect(vm.compactionError == nil)

        vm.tell(
            .compaction(
                ProjectedCompactionEntry(
                    seq: 2, id: "cmp-live", timestamp: 1_795_839_300_000, summary: "整理后的要点", asked: true)))
        #expect(vm.displayItems.count == 1)
        if case .compaction(let id, let summary, _) = vm.displayItems.first {
            #expect(id == "cmp-live")
            #expect(summary == "整理后的要点")
        } else {
            Issue.record("Expected compaction display item")
        }
    }

    /// A long turn: it works, is organized into memory, works on, again, and answers.
    private func organizedTurn(asked: Bool = false) -> [ProjectedEntry] {
        func calls(_ seq: Int, _ id: String, turnMs: Int) -> [ProjectedEntry] {
            [
                .assistant(
                    ProjectedAssistantEntry(
                        seq: seq, id: "m\(seq)",
                        parts: [
                            .text(text: "Now \(id)."),
                            .toolCall(
                                callId: id, name: "bash", args: .object([:]),
                                step: ToolStepLabel(verb: .run, target: id),
                                questions: nil),
                        ], turnMs: turnMs)),
                .toolResult(
                    ProjectedToolResultEntry(
                        seq: seq + 1, id: "r\(seq)", callId: id, turnMs: turnMs + 1000, output: "ok")),
            ]
        }
        func organized(_ seq: Int) -> ProjectedEntry {
            .compaction(ProjectedCompactionEntry(seq: seq, id: "k\(seq)", summary: "so far", asked: asked))
        }
        return [.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))]
            + calls(2, "c1", turnMs: 5_000) + [organized(4)] + calls(5, "c2", turnMs: 60_000) + [organized(7)]
            + [.assistant(ProjectedAssistantEntry(seq: 8, id: "m8", parts: [.text(text: "All done.")], turnMs: 90_000))]
            + [organized(9)]
    }

    @Test("Memory organized on its own does not end a turn, however its entries come in: one row, one time")
    @MainActor
    func turnGoesOnAcrossCompactions() {
        let entries = organizedTurn()
        let whole = MessageParser.buildDisplayItems(from: entries)
        #expect(whole.map(\.id) == ["u1", "m2"])
        guard case .assistant(_, let segments, _, _, _, let took, _, _, _, _) = whole.last else { return }
        #expect(took == 90_000)
        let steps = segments.flatMap { segment -> [ProcessStep] in
            if case .process(_, let steps) = segment { steps } else { [] }
        }
        #expect(steps.filter { if case .organized = $0 { true } else { false } }.map(\.id) == ["k4", "k7", "k9"])

        // From a snapshot that ended anywhere, the rest one by one; and the same with an older page after it.
        for cut in 1...entries.count {
            for page in [0, 1, 4] where page < cut {
                let vm = ConversationViewModel(id: "s1")
                vm.applySnapshot(
                    SnapshotPayload(
                        conversation: "s1", epoch: 1, seq: 0, entries: Array(entries[page..<cut]), total: entries.count,
                        state: .idle, unsent: []))
                for entry in entries[cut...] { vm.tell(entry) }
                if page > 0 { vm.prependHistory(Array(entries[..<page])) }
                #expect(vm.displayItems == whole, "cut \(cut), page \(page)")
            }
        }
    }

    @Test("Memory organized because its person asked stands between two turns")
    func askedCompactionStandsAlone() {
        #expect(
            MessageParser.buildDisplayItems(from: organizedTurn(asked: true)).map(\.id)
                == ["u1", "m2", "k4", "m5", "k7", "m8", "k9"])
    }

    @Test("An older page that ends where the loaded part begins with a compaction gets it into its turn")
    @MainActor
    func olderPageMeetsACompaction() async {
        let entries = organizedTurn()
        let vm = ConversationViewModel(id: "s1")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: Array(entries[3...]), total: entries.count, state: .idle,
                unsent: []))
        await vm.prependHistoryOffMain(Array(entries[..<3]))
        #expect(vm.displayItems == MessageParser.buildDisplayItems(from: entries))
    }

    private func twoSteps() -> [ProjectedEntry] {
        func step(_ call: String, _ seq: Int) -> ProjectedEntry {
            let label = ToolStepLabel(verb: .run, target: call)
            return .assistant(
                ProjectedAssistantEntry(
                    seq: seq, id: "a\(seq)",
                    parts: [.toolCall(callId: call, name: "bash", args: .object([:]), step: label)], turn: "t"))
        }
        return [
            .user(ProjectedUserEntry(seq: 1, id: "t", text: "go")), step("c1", 2),
            .toolResult(ProjectedToolResultEntry(seq: 3, id: "r3", callId: "c1", output: "ok")), step("c2", 4),
        ]
    }

    /// A turn can be longer than all that is loaded: an older page then joins the row of the one that goes on.
    @Test("A step that runs still runs after an older page of its turn has arrived")
    @MainActor
    func olderPageOfTheTurnThatGoesOn() async {
        let entries = twoSteps()
        let live = LiveTurn.working("c2")
        let vm = ConversationViewModel(id: "s1")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [entries[3]], total: entries.count, state: .idle,
                turn: live.wire, unsent: []))
        await vm.prependHistoryOffMain(Array(entries[..<3]))
        #expect(vm.displayItems == MessageParser.buildDisplayItems(from: entries, live: live))
        #expect(vm.displayItems != MessageParser.buildDisplayItems(from: entries))
    }

    @Test("A step that runs still runs in the part of the history a search jumped to")
    @MainActor
    func jumpIntoTheTurnThatGoesOn() async {
        let entries = twoSteps()
        let live = LiveTurn.working("c2")
        let vm = ConversationViewModel(id: "s1")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [entries[3]], total: entries.count, state: .idle,
                turn: live.wire, unsent: []))
        await vm.applyAnchorWindowOffMain(
            HistoryAroundResponse(
                conversation: "s1", epoch: 1, entries: entries, total: entries.count, hasOlder: false, hasNewer: false,
                info: nil))
        #expect(vm.displayItems == MessageParser.buildDisplayItems(from: entries, live: live))
    }

    /// Every order of four entries of six kinds, each with the turn its server says it is of: what is shown must not
    /// depend on where a page ended or what came live.
    @Test("Items built from a page, live entries and an older page are those built from all at once")
    @MainActor
    func anyOrderOfEntriesBuildsTheSame() async {
        func entry(_ kind: Int, _ seq: Int, _ turn: String?) -> ProjectedEntry {
            switch kind {
            case 0: .user(ProjectedUserEntry(seq: seq, id: "u\(seq)", text: "go"))
            case 1:
                .assistant(ProjectedAssistantEntry(seq: seq, id: "a\(seq)", parts: [.text(text: "one")], turn: turn))
            case 2: .notice(ProjectedNoticeEntry(seq: seq, id: "n\(seq)", notice: .dream(body: "News")))
            case 5: .hidden(seq: seq, id: "h\(seq)")
            default:
                .compaction(ProjectedCompactionEntry(seq: seq, id: "k\(seq)", summary: "so far", asked: kind == 4))
            }
        }
        var wrong: [String] = []
        for number in 0..<1296 {
            let kinds = [number / 216, number / 36 % 6, number / 6 % 6, number % 6]
            // What wakes it unseen (5) begins a turn as a message does; a compaction asked for (4) ends one that answered.
            var turn: String?
            var hasAnswered = false
            let entries = kinds.enumerated().map { at, kind in
                let one = entry(kind, at + 1, turn ?? "a\(at + 1)")
                if [0, 2, 5].contains(kind) { turn = one.entryId }
                if kind == 1 { turn = turn ?? one.entryId }
                if kind == 4, hasAnswered { turn = nil }
                if kind != 3 { hasAnswered = kind == 1 }
                return one
            }
            let whole = MessageParser.buildDisplayItems(from: entries)
            for page in 0..<4 {
                for cut in (page + 1)...4 {
                    let vm = ConversationViewModel(id: "s1")
                    vm.applySnapshot(
                        SnapshotPayload(
                            conversation: "s1", epoch: 1, seq: 0, entries: Array(entries[page..<cut]), total: 4,
                            state: .idle, unsent: []))
                    if page > 0 { await vm.prependHistoryOffMain(Array(entries[..<page])) }
                    for entry in entries[cut...] { vm.tell(entry) }
                    if vm.displayItems != whole { wrong.append("\(kinds), page \(page), cut \(cut)") }
                }
            }
        }
        #expect(wrong.isEmpty, "\(wrong.count): \(wrong.prefix(5))")
    }

    @Test("An entry the snapshot had already is shown once")
    @MainActor
    func entryAlreadyInSnapshotIsShownOnce() {
        let vm = ConversationViewModel(id: "s1")
        let user = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))
        let reply = ProjectedEntry.assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "done")]))
        // Stored on the host, then a snapshot, then sent.
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 4, entries: [user, reply], total: 2, state: .idle,
                turn: LiveTurn.at().wire, unsent: []))
        let shown = vm.displayItems
        vm.tell(reply)
        #expect(vm.displayItems == shown)
        vm.tell(user)
        #expect(vm.displayItems == shown)
        // The turn goes on: the next reply joins it.
        vm.tell(.assistant(ProjectedAssistantEntry(seq: 3, id: "a2", parts: [.text(text: "and more")])))
        #expect(vm.displayItems.map(\.id) == ["u1", "a1"])
        #expect(vm.total == 3)
    }

    @Test("A message with nothing to show still ends the turn before it, live as after opening the chat again")
    @MainActor
    func emptyMessageEndsTurn() {
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "go")),
            .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "one")])),
            .user(ProjectedUserEntry(seq: 3, id: "u2", text: "")),
            .assistant(ProjectedAssistantEntry(seq: 4, id: "a2", parts: [.text(text: "two")])),
        ]
        func opened(_ entries: [ProjectedEntry]) -> ConversationViewModel {
            let vm = ConversationViewModel(id: "s1")
            vm.applySnapshot(
                SnapshotPayload(
                    conversation: "s1", epoch: 1, seq: 0, entries: entries, total: entries.count, state: .idle,
                    unsent: []))
            return vm
        }
        let live = opened([entries[0]])
        for entry in entries.dropFirst() { live.tell(entry) }
        #expect(live.displayItems.map(\.id) == ["u1", "a1", "a2"])
        #expect(live.displayItems == opened(entries).displayItems)
    }

    @Test("A reconnect's delta snapshot with a stored reply keeps the answer being streamed")
    @MainActor
    func deltaSnapshotKeepsStreamingDraft() async throws {
        let vm = ConversationViewModel(id: "s1")
        let user = ProjectedEntry.user(ProjectedUserEntry(seq: 1, id: "u1", text: "go"))
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [user], total: 1, state: .idle,
                unsent: []))
        let reply = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "step one")]))
        let delta = SnapshotPayload(
            conversation: "s1", epoch: 1, seq: 5, entries: [reply], total: 2, state: .idle,
            turn: LiveTurn.saying("Hello").wire, unsent: [], delta: true,
            baseSeq: 1)
        #expect(await vm.applySnapshotOffMain(delta))
        vm.write(", world")
        vm.flushWords()
        #expect(vm.turn?.parts.first?.text == "Hello, world" && vm.displayItems.count == 2)
    }

    @Test("Projected tool_result durationMs (including 0 ms and <100ms) overrides coarse timestamp delta")
    @MainActor
    func toolExecutionEndCapturesMeasuredDuration() throws {
        let vm = ConversationViewModel(id: "s1")
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s1", epoch: 1, seq: 0, entries: [], total: 0, state: .idle,
                unsent: []))
        vm.tell(
            .assistant(
                ProjectedAssistantEntry(
                    seq: 1,
                    id: "a1",
                    timestamp: 1_797_242_400_000,
                    parts: [
                        .toolCall(
                            callId: "tc-1", name: "bash", args: .object(["command": .string("ls")]),
                            step: ToolStepLabel(verb: .list, target: ".", group: .list, activity: .browse))
                    ]
                )))
        vm.tell(
            .toolResult(
                ProjectedToolResultEntry(
                    seq: 2,
                    id: "r1",
                    timestamp: 1_797_242_405_000,
                    callId: "tc-1",
                    toolName: "bash",
                    isError: false,
                    durationMs: 42,
                    output: "ok"
                )))

        guard case .assistant(_, let segments, _, _, _, _, _, _, _, _) = vm.displayItems.first,
            case .process(_, let steps) = segments.first,
            case .tool(_, _, _, _, _, _, let detail) = steps.first
        else {
            Issue.record("Expected assistant tool step")
            return
        }
        #expect(detail?.durationMs == 42)
    }

    @Test(
        "applyEntryUpdate replaces loaded entry in place, updates mediaRev, and never appends or ends what is being written"
    )
    @MainActor
    func entryUpdatedReplacesInPlacePreservingDraft() throws {
        let vm = ConversationViewModel(id: "s-upd")
        let fid = String(repeating: "a", count: 64)
        let pending = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "![pic](gooko://pending?path=%2Ftmp%2Fa.png)")]))
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s-upd",
                epoch: 1,
                seq: 1,
                entries: [pending],
                total: 1,
                state: .idle, turn: LiveTurn.saying("still writing").wire,
                unsent: [],
                mediaRev: 2
            ))
        #expect(vm.mediaRev == 2)
        #expect(vm.tailCursor?.mediaRev == 2)
        let scrollBefore = vm.scrollTrigger

        let file = FileObject(id: fid, name: "a.png", mediaType: "image/png", size: 1200, width: 800, height: 600)
        let resolved = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1, id: "a1", parts: [.text(text: "![pic](gooko://files/\(fid))")],
                files: [fid: file], embeddedFileIds: [fid]))
        vm.applyEntryUpdate(resolved, mediaRev: 5)

        #expect(vm.mediaRev == 5)
        #expect(vm.tailCursor?.mediaRev == 5)
        #expect(vm.total == 1)
        #expect(vm.scrollTrigger == scrollBefore)
        #expect(vm.turn?.parts.first?.text == "still writing")
        if case .assistant(_, _, _, _, let files, _, _, _, _, _) = vm.displayItems.first {
            #expect(files[fid]?.width == 800)
        } else {
            Issue.record("Expected updated assistant item")
        }

        // An entry_updated for an unloaded seq must NOT append or bump total.
        let unseen = ProjectedEntry.assistant(
            ProjectedAssistantEntry(seq: 50, id: "a50", parts: [.text(text: "unloaded")]))
        vm.applyEntryUpdate(unseen, mediaRev: 6)
        #expect(vm.mediaRev == 6)
        #expect(vm.total == 1)
        #expect(vm.displayItems.count == 1)
    }
}
