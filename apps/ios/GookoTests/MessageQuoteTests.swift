import Foundation
import Testing
import UIKit

@testable import Gooko

/// Replying to a passage: what is quoted, where the quote goes back to, and that the draft keeps it.
@MainActor
@Suite("Messages that reply to a quote")
struct MessageQuoteTests {
    private let quote = MessageQuote(text: "All green\nShip it?", seq: 4)

    private func conversation() -> ConversationViewModel {
        let vm = ConversationViewModel(id: "s-1")
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "Is it **ready**?")),
            .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "Let me look.")])),
            .hidden(seq: 3, id: "h1", timestamp: nil),
            .assistant(ProjectedAssistantEntry(seq: 4, id: "a2", parts: [.text(text: "## All green\n\n- Ship it?")])),
            .user(ProjectedUserEntry(seq: 5, id: "u2", text: "Yes", quote: quote)),
        ]
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s-1", epoch: 1, seq: 5, entries: entries, total: 5, state: .idle,
                unsent: []))
        return vm
    }

    @Test("A quote of a turn goes back to its last words, not to its first step; one still being sent goes nowhere")
    func goesBackToTheWordsQuoted() {
        let vm = conversation()
        #expect(vm.displayItems.count == 3)
        #expect(vm.displayItems.map { vm.quotedSeq(itemId: $0.id) } == [1, 4, 5])
        #expect(vm.quotedSeq(itemId: "sending-k1") == nil)
        #expect(vm.displayItemId(containingSeq: 4) == vm.displayItems[1].id)
    }

    @Test("Only a reply is quoted, as it reads; not the person's own words, nor a turn of steps alone")
    func quotesWordsNotMarkdown() {
        let rows = ChatRow.rows(items: conversation().displayItems)
        #expect(rows[0].quotableText == nil)
        #expect(rows[1].quotableText?.contains("All green") == true)
        #expect(rows[1].quotableText?.contains("#") == false)
        let steps = ChatRow(
            id: "t",
            kind: .assistant(
                segments: [
                    .process(
                        id: "p",
                        steps: [
                            .tool(id: "c", name: "bash", summary: "ls", isError: false, output: "ok", isRunning: false)
                        ])
                ], toolImages: [], stop: nil, files: [:], streaming: false), gapAbove: 0)
        #expect(steps.quotableText == nil)
        #expect(
            MarkdownPlainText.lines("Run **this**:\n```sh\n# all of it\n  make -j\n```")
                == "Run this:\n# all of it\n  make -j")
    }

    @Test("The message shows its quote over the bubble, and a tap on it goes back; without an entry it is only shown")
    func showsTheQuote() throws {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        func taps(_ quote: MessageQuote?) -> (height: CGFloat, actions: [ChatAction]) {
            let row = ChatRow(id: "u2", kind: .user(text: "Yes", files: [], answers: [], quote: quote), gapAbove: 0)
            let layout = ChatRowLayoutEngine.layout(
                row, context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
            return (
                layout.height, layout.nodes.compactMap { if case .tap(_, let action, _) = $0 { action } else { nil } }
            )
        }
        #expect(taps(quote).actions == [.openQuote(seq: 4)])
        #expect(taps(MessageQuote(text: "All green")).actions.isEmpty)
        #expect(taps(MessageQuote(text: "All green")).height > taps(nil).height)
    }

    @Test("The message is drawn with its quote while it is sent, and sent with it")
    func sendsTheQuote() throws {
        let vm = conversation()
        vm.addSending(key: "k1", text: "Yes", files: [], quote: quote)
        guard case .user(_, _, _, _, _, _, let drawn, _) = try #require(vm.outgoing.first).item else {
            Issue.record("not a message")
            return
        }
        #expect(drawn == quote)
        for command in [
            Command.prompt(message: "Yes", quote: quote), .steer(message: "Yes", quote: quote),
            .followUp(message: "Yes", quote: quote),
        ] {
            let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(command))
            #expect(sent["quote"]?["text"]?.stringValue == quote.text)
        }
    }

    @Test("A draft keeps its quote while it is typed, over a relaunch and between devices")
    func draftKeepsTheQuote() async throws {
        let suite = "gooko.tests.quote.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var clockMs: Double = 1_700_000_000_000
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        var pushed: [DraftRecord] = []
        store.cloudPusher = { _, draft in
            pushed.append(draft)
            return true
        }
        store.setQuote(quote, for: "s-1")
        // A quote alone is a draft: the list says what it is about, each time it is asked.
        #expect(store.hasDraft(for: "s-1"))
        #expect(store.draftPreview(for: "s-1") == "“All green Ship it?”")
        #expect(store.draftPreview(for: "s-1") == "“All green Ship it?”")
        store.setText("Yes", for: "s-1")
        store.setText("", for: "s-1")
        store.setText("Yes, ship", for: "s-1")
        await waitUntil { pushed.last?.text == "Yes, ship" }
        #expect(pushed.last?.text == "Yes, ship")
        #expect(pushed.last?.quote == quote)
        store.flush()
        #expect(ComposerDraftStore(defaults: defaults, nowMs: { clockMs }).quote(for: "s-1") == quote)

        // Taken out on another device, with the words kept.
        clockMs += 10
        store.applyRemoteDraft(conversation: "s-1", text: "Yes, ship", updatedAt: clockMs)
        #expect(store.quote(for: "s-1") == nil)
        #expect(store.text(for: "s-1") == "Yes, ship")
        clockMs += 10
        store.applyRemoteSnapshot(["s-1": DraftRecord(text: "", updatedAt: clockMs, quote: quote)])
        #expect(store.quote(for: "s-1") == quote)
    }

    @Test("Sending takes the quote out of the draft, unless another passage was picked meanwhile")
    func sendingClearsTheQuote() throws {
        let suite = "gooko.tests.quote.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        store.setQuote(quote, for: "s-1")
        store.setText("Yes", for: "s-1")
        store.clearSubmitted(for: "s-1", expectedText: "Yes", submittedAttachmentIds: [], quote: quote)
        #expect(!store.hasDraft(for: "s-1"))

        store.setText("Yes", for: "s-1")
        store.setQuote(MessageQuote(text: "Another"), for: "s-1")
        store.clearSubmitted(for: "s-1", expectedText: "Yes", submittedAttachmentIds: [], quote: quote)
        #expect(store.quote(for: "s-1")?.text == "Another")
    }

    @MainActor
    @Test("A queued message taken back to be written anew goes under the draft whole, and the draft's uploads go on")
    func takenBack() throws {
        let suite = "gooko.queue.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults)
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil), draftStore: store)
        func file(_ digit: String, _ name: String) -> FileObject {
            FileObject(id: String(repeating: digit, count: 64), name: name, mediaType: "text/plain", size: 3)
        }
        let uploading = StagedAttachment(name: "log.txt", byteSize: 3)
        store.setText("my draft", for: "s-1")
        store.setAttachments([uploading], for: "s-1")
        let upload = Task<Void, Never> { try? await Task.sleep(for: .seconds(60)) }
        defer { upload.cancel() }
        store.registerUploadTask(id: uploading.id, task: upload)

        let first = QueuedMessage(
            id: "q1", mode: "follow_up", text: "And then?", files: [file("b", "more.txt")], quote: quote)
        app.takeBack([first], conversation: "s-1")
        #expect(store.text(for: "s-1") == "my draft\n\nAnd then?")
        #expect(store.quote(for: "s-1") == quote)
        #expect(!upload.isCancelled)
        store.updateAttachment(id: uploading.id) { $0.uploadedFile = file("a", "log.txt") }
        #expect(store.attachments(for: "s-1").map(\.uploadedFile?.name) == ["log.txt", "more.txt"])

        // The draft replies to something by now: that stays, and what this one replies to stands above its words.
        let second = QueuedMessage(id: "q2", mode: "follow_up", text: "And now?", quote: MessageQuote(text: "Later."))
        app.takeBack([second], conversation: "s-1")
        #expect(store.quote(for: "s-1") == quote)
        #expect(store.text(for: "s-1") == "my draft\n\nAnd then?\n\n> Later.\n\nAnd now?")

        // Two are attached. One more file than a message can hold: it is not taken, and the host keeps it.
        let third = QueuedMessage(
            id: "q3", mode: "follow_up", text: "These too", files: [file("b", "more.txt"), file("c", "last.txt")])
        #expect(!store.hasRoom(for: third, in: "s-1", maxFiles: 2))
        #expect(store.putBack([third], for: "s-1", maxFiles: 2).isEmpty)
        #expect(store.hasRoom(for: third, in: "s-1", maxFiles: 3))
        #expect(store.putBack([third], for: "s-1", maxFiles: 3).map(\.id) == ["q3"])
        #expect(store.attachments(for: "s-1").count == 3)
    }

    @MainActor
    @Test("A change of the queue that the host did not hear leaves the message to be changed again")
    func changeNotHeard() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let editor = ChatQueueEditor()
        let item = QueuedMessage(id: "q1", mode: "follow_up", text: "first", ownWords: true)
        await #expect(throws: (any Error).self) {
            try await editor.deleteItem(item, giveBack: true, appState: app, conversationId: "s-1")
        }
        #expect(editor.busyItemId == nil)
        #expect(editor.noticeMessage == nil, "it was not sent")
    }
}
