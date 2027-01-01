import Foundation
import Testing

@testable import Gooko

/// Every message in test/fixtures/protocol-samples.json (written and typed by test/protocol-samples.test.ts against
/// src/protocol.ts) decodes with this app's own copy of the protocol: a field the server dropped or made optional and
/// `ProtocolModels.swift` still requires fails here, not on a phone.
@Suite("Protocol samples")
struct ProtocolSamplesTests {
    private struct Sample: Decodable {
        let name: String
        let message: JSONValue
    }

    @Test("Decodes every sample the server side wrote")
    func decodesEverySample() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        #expect(samples.count >= 20)
        // An app that follows a conversation by its turn is not sent these (`SubscribeSpec.turn`).
        let others: Set = ["live", "entry"]
        for sample in samples where !others.contains(sample.message["t"]?.stringValue ?? "") {
            let data = try JSONEncoder().encode(sample.message)
            do {
                let message = try JSONDecoder().decode(ServerMessage.self, from: data)
                if case .unknown(let type) = message { Issue.record("\(sample.name): no case for \"\(type)\"") }
            } catch {
                Issue.record("\(sample.name): \(error)")
            }
        }
    }

    @Test("Reads each kind of a conversation's records")
    func readsConversationRecords() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let sample = try #require(samples.first { $0.name == "response, conversation records" })
        guard
            case .response(_, let result?, _) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(sample.message))
        else {
            Issue.record("not a response")
            return
        }
        let page = try JSONDecoder().decode(
            ConversationRecordsResponse.self, from: JSONEncoder().encode(result))
        let kinds = page.records.map { record in
            switch record.content {
            case .message(let message): "\(message.role) \(message.senderName ?? "-")"
            case .media(let file): "media \(file.name)"
            case .file(let file): "file \(file.name)"
            case .link(let link): "link \(link.host) \(link.iconKind ?? "-")"
            }
        }
        #expect(
            kinds == [
                "user Release notes", "assistant -", "media shot.png", "file report.md", "link github.com github",
                "link example.com -",
            ])
        #expect(page.cursor == "37:5")
    }

    @Test("Keeps what the samples say, not just their shape")
    func keepsValues() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let welcome = try #require(samples.first { $0.name == "welcome, everything set" })
        guard
            case .welcome(let payload) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(welcome.message))
        else {
            Issue.record("not a welcome")
            return
        }
        #expect(payload.conversations.map(\.id) == ["s-1", "main_u1"])
        #expect(payload.conversations.first?.unread == true)
        #expect(payload.conversations.first?.mark == .needs)
        #expect(payload.projects.first?.folders.count == 2)
        #expect(payload.assistants?.map(\.name) == ["Alice", "Bob"])
        #expect(payload.assistants?.map(\.tint?.dark.bubble) == ["#1a3d26", nil])
        #expect(payload.host?.push?.modes == ["direct"])
        #expect(payload.host?.uploads == UploadLimits(maxFileBytes: 524_288_000, maxFiles: 12))
        #expect(payload.selfInfo?.push?.status == "active")
        // Protocol 15: where a task stands is the server's, as it said it.
        #expect(payload.tasks?.map(\.attention) == [.parked, .quiet])
        #expect(payload.tasks?.map(\.reason) == [.parked, .idle])
        #expect(payload.tasks?.first?.mark == .new)
        #expect(payload.tasks?.first?.parkUntil == 1_765_800_000_000)

        #expect(payload.drafts?["main_u1"]?.quote?.seq == 1)

        let decisionSnap = try #require(
            samples.first { $0.name == "snapshot, idle with pending decision, with its turn" })
        guard
            case .snapshot(let snap) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(decisionSnap.message))
        else {
            Issue.record("not a snapshot")
            return
        }
        #expect(snap.dock?.pendingDecision?.callId == "ask-1")
        #expect(snap.dock?.pendingDecision?.questions.count == 1)
        #expect(snap.dock?.pendingDecision?.questions.first?.options.first?.recommended == true)
        #expect(snap.dock?.pendingDecision?.questions.first?.facts.count == 1)
        #expect(snap.dock?.routineSecretNotices.first?.routine == "nightly-check")
        #expect(snap.dock?.notices.count == 2)
        #expect(snap.dock?.mcpSignInNotices == [McpSignInNotice(server: "github", resumes: true)])

        // A finished task whose folder was put away is not in the list: the snapshot says what it is, and it can be
        // written in; a removed assistant can only be read.
        let doneSnap = try #require(
            samples.first { $0.name == "snapshot, a finished task whose folder was put away, with its turn" })
        guard
            case .snapshot(let done) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(doneSnap.message))
        else {
            Issue.record("not a snapshot")
            return
        }
        #expect(done.info?.title == "Fix the export")
        #expect(done.info?.doneAt != nil)
        #expect(done.info?.isReadOnly == false)

        let updateSnap = try #require(samples.first { $0.name == "snapshot, idle with update decision, with its turn" })
        guard
            case .snapshot(let upd) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(updateSnap.message))
        else {
            Issue.record("not an update snapshot")
            return
        }
        // The update card is the docked decision, as on the desktop app: one approval question carrying its request.
        #expect(upd.dock?.pendingDecision?.callId == "req-1")
        #expect(upd.dock?.pendingDecision?.updateRequest == "req-1")
        #expect(upd.dock?.pendingDecision?.questions.first?.kind == .approval)
        #expect(upd.dock?.attention.count == 2)
        if case .update(let id, _, _, _, let card) = upd.dock?.attention.first {
            #expect(id == "req-1")
            #expect(card.behind == 2)
        } else {
            Issue.record("expected .update attention item")
        }
        #expect(upd.dock?.pendingSecretRequest?.id == "sec-1")
        #expect(upd.dock?.pendingSecretRequest?.callId == "call-sec-1")
        #expect(upd.dock?.pendingSecretRequest?.name == "API_TOKEN")
        #expect(upd.dock?.pendingSecretRequest?.reason == "Needed for deploy check")
        #expect(upd.dock?.pendingSecretRequest?.more == 1)
        #expect(upd.dock?.pendingSecretRequest?.replace == true)
        #expect(upd.dock?.pendingSecretRequest?.routine?.id == "r-1")
        #expect(payload.conversations.first?.runningJobs == 1)
        #expect(payload.conversations.first?.pendingJobs == 2)

        let set = try #require(samples.first { $0.name == "dock attention set" })
        let cleared = try #require(samples.first { $0.name == "dock cleared" })
        let docks = try [set, cleared].map { sample -> Dock in
            guard
                case .dock(_, _, _, let dock) = try JSONDecoder().decode(
                    ServerMessage.self, from: JSONEncoder().encode(sample.message))
            else {
                Issue.record("expected a dock")
                throw CancellationError()
            }
            return dock
        }
        #expect(docks[0].pendingDecision?.callId == "ask-2")
        #expect(docks[0].pendingDecision?.submitting == true)
        #expect(docks[1].attention.isEmpty)

        // Verify all v12 ProjectedEntry variants, InputDetails, and queue/handoff metadata decode with exact cases.
        let runningSample = try #require(samples.first { $0.name == "snapshot, running, with its turn" })
        guard
            case .snapshot(let running) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(runningSample.message))
        else {
            Issue.record("not a running snapshot")
            return
        }
        #expect(running.entries.count == 17)
        if case .hidden(let seq, let id, _) = running.entries[0] {
            #expect(seq == 1)
            #expect(id == "h1")
        } else {
            Issue.record("expected .hidden entry")
        }
        if case .user(let u) = running.entries[1] {
            #expect(u.quote == MessageQuote(text: "All green\nShip it?", seq: 1))
        } else {
            Issue.record("expected .user entry with a quote")
        }
        #expect(running.dock?.queue.first?.quote?.seq == 1)
        #expect(running.dock?.handoff.first?.asQueued.quote?.seq == 1)
        if case .assistant(let a) = running.entries[2] {
            #expect(a.todo == "Verify screenshot")
            let reportId = String(repeating: "b", count: 64)
            #expect(a.files?[reportId]?.name == "report.md")
            #expect(a.files?[reportId]?.line == 3)
            if case .error(let kind, let message, _) = a.stop {
                #expect(kind == .rateLimit)
                #expect(message == "Rate limited")
            } else {
                Issue.record("expected .error stop")
            }
        } else {
            Issue.record("expected .assistant entry")
        }
        if case .assistant(let a2) = running.entries[3] {
            #expect(a2.stop == .aborted(leakedToolCall: "ask_user"))
            #expect(a2.tooLarge == true)
        } else {
            Issue.record("expected leaked-tool-call .assistant entry")
        }
        if case .toolResult(let tr) = running.entries[4] {
            #expect(tr.durationMs == 1250)
            #expect(tr.ended == .stopped)
            #expect(tr.nestedCalls?.calls.first?.name == "grep")
            #expect(tr.files?.first?.source == "inline")
        } else {
            Issue.record("expected .toolResult entry")
        }
        if case .user(let u) = running.entries[5] {
            #expect(u.answers?.first?.answer == "Ship")
            #expect(u.files?.first?.name == "shot.png")
            #expect(u.files?.first?.width == 640)
        } else {
            Issue.record("expected .user answer entry")
        }
        if case .trigger(let t) = running.entries[6], case .job(let jobs, let failed) = t.details {
            #expect(jobs.count == 1)
            #expect(failed == false)
            #expect(t.line == .job(name: "Run tests", code: nil, failed: false))
        } else {
            Issue.record("expected .job trigger")
        }
        if case .user(let peerUser) = running.entries[7] {
            #expect(peerUser.peer?.id == "a1")
            #expect(peerUser.peer?.name == "Alice")
            #expect(peerUser.said == ["Does the diff look right?", "Only the tests, please"])
        } else {
            Issue.record("expected .user peer entry")
        }
        if case .trigger(let t) = running.entries[8],
            case .prFollow(let nums, let failedChecks, _, let comments, _) = t.details
        {
            #expect(nums == [42])
            #expect(failedChecks == 1)
            #expect(comments == 2)
            #expect(t.line == .pr(number: 42))
            #expect(t.lines == [.jobs(count: 2, failed: true), .pr(number: 42)])
        } else {
            Issue.record("expected .prFollow trigger")
        }
        if case .trigger(let t) = running.entries[9], case .handover(let taskId, let title, let project) = t.details {
            #expect(t.absorb == false)
            #expect(taskId == "task_1")
            #expect(title == "Ship v11")
            #expect(project == "App")
        } else {
            Issue.record("expected .handover trigger")
        }
        if case .trigger(let t) = running.entries[10], case .secretResume(let items) = t.details {
            #expect(items.first?.name == "API_KEY")
        } else {
            Issue.record("expected .secretResume trigger")
        }
        if case .notice(let n) = running.entries[11], case .notes(let notes) = n.notice {
            #expect(notes.cards?.first?.title == "Fix login")
            #expect(notes.cards?.first?.expanded == true)
            #expect(notes.cards?.last?.preview == "Stopped at the second page, see the shot")
            #expect(notes.rest?.finding?.title == "Nightly")
            #expect(notes.line == .results(ofTasks: true, count: 1, name: "Tidy docs", errors: 1, stopped: 0))
            #expect(notes.absorb == nil)
        } else {
            Issue.record("expected .notes notice")
        }
        if case .notice(let n) = running.entries[12], case .routineResult(let name, _, _) = n.notice {
            #expect(name == "Daily digest")
        } else {
            Issue.record("expected .routineResult notice")
        }
        if case .notice(let n) = running.entries[13], case .extensionError(let path, let event, _) = n.notice {
            #expect(path == "/ext/a.ts")
            #expect(event == "turn_end")
        } else {
            Issue.record("expected .extensionError notice")
        }
        if case .notice(let n) = running.entries[14], case .dream(let body, let preview) = n.notice {
            #expect(body == "Organized 3 notes")
            #expect(preview == "Organized 3 notes")
        } else {
            Issue.record("expected .dream notice")
        }
        if case .notice(let n) = running.entries[16], case .notes(let notes) = n.notice {
            #expect(notes.absorb == true)
            #expect(notes.lines?.last == .results(ofTasks: false, count: 1, name: "Nova", errors: 0, stopped: 1))
        } else {
            Issue.record("expected .notes notice of results")
        }
        if case .compaction(let c) = running.entries[15] {
            #expect(c.summary == "Earlier discussion summarized.")
            #expect(c.asked)
        } else {
            Issue.record("expected .compaction entry")
        }
        #expect(running.dock?.queue.first?.intent == "answer")
        #expect(running.dock?.queue.first?.answers?.count == 1)
        #expect(running.dock?.handoff.first?.intent == "handover")
        #expect(
            running.dock?.handoff.first?.trigger
                == SystemTrigger(line: .handover(name: "Ship v11", project: "App"), body: ""))
    }

    @Test("A Stop's answer carries the waiting messages it took, with their attachments")
    func stopDropped() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let sample = try #require(samples.first { $0.name == "ack, a stop that took waiting messages with it" })
        guard
            case .ack(_, let status, _, let dropped, _) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(sample.message))
        else {
            Issue.record("not an ack")
            return
        }
        #expect(status == "accepted")
        #expect(dropped.map(\.text) == ["look at this", "then that"])
        #expect(dropped.first?.files?.first?.name == "shot.png")
        #expect(dropped.first?.isSteer == true)
    }

    /// Protocol 13: the server words a tool call and sends the label with it, stored, running and as it starts.
    @Test("Reads each tool call's step label as the server worded it")
    func stepLabels() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        func message(_ name: String) throws -> ServerMessage {
            let sample = try #require(samples.first { $0.name == name })
            return try JSONDecoder().decode(ServerMessage.self, from: JSONEncoder().encode(sample.message))
        }

        guard case .turn(_, _, _, let told) = try message("turn, tool calls with their step labels"),
            case .assistant(let stored)? = told.entries?.first
        else {
            Issue.record("not an assistant entry")
            return
        }
        let labels = stored.parts.compactMap { part -> ToolStepLabel? in
            if case .toolCall(_, _, _, let step, _, _, _) = part { step } else { nil }
        }
        #expect(
            labels == [
                ToolStepLabel(verb: .say, target: "Clear the build output", risks: [.discard], activity: .command),
                ToolStepLabel(verb: .read, target: "src/index.ts", group: .read, activity: .read),
                ToolStepLabel(verb: .write, target: "acme-app", ref: .project, activity: .config),
                ToolStepLabel(verb: .findTool, target: "issue tracker", minor: true, activity: .search),
                ToolStepLabel(verb: .search, target: "login", place: "src/auth", group: .search, activity: .search),
                ToolStepLabel(
                    verb: .mcp, target: "login", quote: true, subject: "Acme · search issues", activity: .search),
            ])
        // Stored again by this app (the history cache), an entry keeps its labels.
        let entry = ProjectedEntry.assistant(stored)
        #expect(try JSONDecoder().decode(ProjectedEntry.self, from: JSONEncoder().encode(entry)) == entry)

        // Written, running: what the turn that goes on is at.
        guard case .snapshot(let snapshot) = try message("snapshot, running, with its turn"),
            case .turn(_, _, _, let goesOn) = try message("turn, its work goes on"),
            case .turn(_, _, _, let over) = try message("turn, over")
        else {
            Issue.record("not a turn")
            return
        }
        let turn = try #require(LiveTurn(wire: snapshot.turn))
        #expect(turn.id == "u1" && turn.now == .working(calls: ["t1"]) && turn.parts.map(\.text) == ["On it"])
        #expect(turn.steps["t1"]?.tail == "ok" && turn.steps["t1"]?.waitsForRoom == true)
        #expect(snapshot.now == 1_765_000_002_000)
        let atWork = try ConversationReducer.applyTurn(goesOn, to: .empty)
        #expect(atWork.turn == snapshot.turn)
        #expect(try ConversationReducer.applyTurn(over, to: atWork).turn == nil)
    }
}

extension ProtocolSamplesTests {
    /// Protocol 14: what depends only on the entries before one comes worked out by the server.
    @Test("Reads a result's receipt and a message's thinking time as the server sends them")
    func receiptsAndTimes() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        func entry(_ name: String) throws -> ProjectedEntry {
            let sample = try #require(samples.first { $0.name == name })
            let message = try JSONDecoder().decode(ServerMessage.self, from: JSONEncoder().encode(sample.message))
            guard case .turn(_, _, _, let told) = message, let entry = told.entries?.first else {
                Issue.record("\(name): not an entry")
                throw CancellationError()
            }
            return entry
        }
        func receipt(_ kind: String) throws -> ToolReceipt {
            let stored = try entry("turn, a result with its receipt (\(kind))")
            guard case .toolResult(let result) = stored else {
                Issue.record("\(kind): not a tool result")
                throw CancellationError()
            }
            #expect(result.durationMs == 20)
            // Stored again by this app (the history cache), a result keeps its receipt.
            #expect(try JSONDecoder().decode(ProjectedEntry.self, from: JSONEncoder().encode(stored)) == stored)
            #expect(MessageParser.extractToolResult(from: stored)?.summary.receipt == result.receipt)
            return try #require(result.receipt)
        }

        #expect(
            try receipt("memory")
                == ToolReceipt(
                    key: "memory:memory/preferences.md", kind: .memory, target: "memory/preferences.md",
                    preview: ToolReceipt.Preview(
                        mode: "edit",
                        changes: [
                            ToolReceipt.DiffChunk(removed: "- Tabs", added: "- Spaces"),
                            ToolReceipt.DiffChunk(added: "- Helix"),
                            ToolReceipt.DiffChunk(removed: "- Vim"),
                        ])))
        #expect(
            try receipt("profile")
                == ToolReceipt(
                    key: "profile:USER.md", kind: .profile, target: "USER.md", detail: "31 chars",
                    preview: ToolReceipt.Preview(mode: "write", content: "# Owner\n- Prefers short answers")))
        #expect(
            try receipt("project")
                == ToolReceipt(
                    key: "project:acme-app", kind: .project, target: "acme-app", project: "acme-app",
                    detail: "env: +API_URL"))
        #expect(
            try receipt("skill-delete")
                == ToolReceipt(key: "skill-delete:assistant:review", kind: .skillDelete, target: "review"))

        let sample = try #require(samples.first { $0.name == "snapshot, running, with its turn" })
        guard
            case .snapshot(let snapshot) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(sample.message))
        else {
            Issue.record("not a snapshot")
            return
        }
        let thinking = snapshot.entries.compactMap { entry -> Int? in
            if case .assistant(let assistant) = entry { assistant.thinkingMs } else { nil }
        }
        #expect(thinking == [1800])
        // Read back after encoding, as the history cache keeps them.
        let turnTimes = snapshot.entries.compactMap { entry -> Int? in
            switch entry {
            case .assistant(let assistant): assistant.turnMs
            case .toolResult(let result): result.turnMs
            default: nil
            }
        }
        #expect(turnTimes == [5000])
    }
}

@Suite("Server compatibility")
struct ServerCompatTests {
    @Test("Says which side to update when the versions differ")
    func compat() {
        #expect(ServerCompat.of(serverProtocol: 4, appProtocol: 4) == .ok)
        #expect(ServerCompat.of(serverProtocol: 3, appProtocol: 4) == .serverOlder)
        #expect(ServerCompat.of(serverProtocol: nil, appProtocol: 4) == .serverOlder)
        #expect(ServerCompat.of(serverProtocol: 5, appProtocol: 4) == .appOlder)
    }
}
