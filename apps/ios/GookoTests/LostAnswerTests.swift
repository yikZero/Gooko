import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The connection goes before the host has answered: whether it has the message is not known then, and only the host
/// says so.
@Suite("A message whose answer was lost", .serialized, .keyboard)
@MainActor
struct LostAnswerTests {
    /// The app with a host that answers what the test says, over connections that come and go.
    @MainActor
    private final class Phone {
        static let url = "wss://192.168.1.10:4801"
        let app: AppState
        let dialer: MockDialer
        private let reachable: MockDialer.Behavior
        private var window: UIWindow?
        private var reader: ScreenReader?

        init(
            outbox: Outbox = Outbox(), connects: Bool = true, shown: ShownConnection = ShownConnection()
        ) async throws {
            reachable = try Self.reachable(speaking: AppIdentity.protocolVersion)
            dialer = MockDialer(behaviors: [
                Self.url: connects ? reachable : .fail(TransportError.disconnected)
            ])
            let defaults = try #require(UserDefaults(suiteName: "gooko.tests.lost.\(UUID().uuidString)"))
            app = AppState(
                storage: InMemoryPairingStorage(
                    pairing: StoredPairing(
                        urls: [Self.url], fp: "fp", token: "token", deviceId: "phone-\(UUID().uuidString)",
                        lastGoodURL: Self.url)),
                connection: GookoConnection(dialer: dialer), historyCache: HistoryCacheStore(databaseURL: nil),
                draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0), outbox: outbox,
                shownConnection: shown)
            app.bootstrap()
            let app = app
            if connects { await waitUntil { app.connectionStatus == .connected && app.hostInfo != nil } }
        }

        private static func reachable(speaking version: Int) throws -> MockDialer.Behavior {
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [], protocol: version,
                uploads: UploadLimits(maxFileBytes: 1_000_000, maxFiles: 3))
            let info = try #require(String(data: JSONEncoder().encode(host), encoding: .utf8))
            return .succeedAfter(
                .zero, incoming: [#"{"t":"welcome","host":\#(info),"projects":[],"conversations":[],"tasks":[]}"#])
        }

        var chat: ConversationViewModel { app.viewModel(for: "s-1") }
        var draft: String { app.draftStore.text(for: "s-1") }

        func openChat() async throws -> UITextView {
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(
                rootView: NavigationStack {
                    ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
                })
            window.makeKeyAndVisible()
            let reader = try ScreenReader(window)
            (self.window, self.reader) = (window, reader)
            func find() -> UITextView? { reader.first { ($0 as? UITextView)?.isEditable == true } as? UITextView }
            await waitUntil { find() != nil }
            return try #require(find())
        }

        /// Writes `text` and sends it. It has left the composer, and the phone, when this returns.
        func write(_ text: String, in field: UITextView) async throws {
            let before = commands().count
            await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
            field.insertText(text)
            try await reader?.press(L10n.t("composer.sendA11y"))
            await waitUntil { self.commands().count == before + 1 && field.text.isEmpty }
        }

        func press(_ label: String) async throws { try await reader?.press(label) }

        func lose(comesBack: Bool) async {
            dialer.now(Self.url, comesBack ? reachable : .fail(TransportError.disconnected))
            let sockets = dialer.createdSockets.count
            dialer.createdSockets.last?.lose()
            await waitUntil { self.app.connectionStatus != .connected || self.dialer.createdSockets.count > sockets }
            guard comesBack else { return }
            await waitUntil { self.dialer.createdSockets.count > sockets && self.app.connectionStatus == .connected }
        }

        /// The host comes back as another version of itself.
        func comeBack(speaking version: Int) async throws {
            dialer.now(Self.url, try Self.reachable(speaking: version))
            let sockets = dialer.createdSockets.count
            dialer.createdSockets.last?.lose()
            await waitUntil { self.dialer.createdSockets.count > sockets && self.app.hostInfo?.protocol == version }
        }

        private func sent(on sockets: [MockWebSocketHandle], _ type: String) -> [[String: Any]] {
            sockets.flatMap(\.sentTexts)
                .compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .filter { $0["t"] as? String == type }
        }

        /// The commands sent over all connections.
        func commands() -> [[String: Any]] { sent(on: dialer.createdSockets, "command") }
        /// Over the one there is.
        func commandsNow() -> [[String: Any]] { sent(on: dialer.createdSockets.suffix(1), "command") }
        func asked(_ method: RpcMethod) -> [[String: Any]] {
            sent(on: dialer.createdSockets, "request").filter { $0["method"] as? String == method.rawValue }
        }

        /// The text other devices were last told.
        func savedDraft() -> String? {
            (asked(.conversationsDraftSave).last?["params"] as? [String: Any])?["text"] as? String
        }

        /// When that was written.
        func savedAt() -> Double {
            (asked(.conversationsDraftSave).last?["params"] as? [String: Any])?["updatedAt"] as? Double ?? 0
        }

        /// The keys the host was told to show as unsent no more.
        func letGo() -> [[String]] {
            asked(.conversationsUnsentDismiss).compactMap {
                ($0["params"] as? [String: Any])?["keys"] as? [String]
            }
        }

        func receive(_ text: String) { dialer.createdSockets.last?.receive(text) }

        func close() async {
            window?.isHidden = true
            window?.rootViewController = nil
            await app.connection.stop()
        }
    }

    private func key(_ frame: [String: Any]) -> String { frame["key"] as? String ?? "" }
    private func text(_ frame: [String: Any]) -> String {
        (frame["command"] as? [String: Any])?["message"] as? String ?? ""
    }

    enum Became: String, CaseIterable {
        /// It had arrived, and only the answer was lost.
        case duplicate
        /// It had not.
        case accepted
    }

    @Test(
        "Asked again under its key as soon as there is a connection: nothing is in the composer but what was typed since",
        arguments: Became.allCases)
    func askedAgain(_ became: Became) async throws {
        let phone = try await Phone()
        let field = try await phone.openChat()
        try await phone.write("The first", in: field)
        try await phone.write("The second", in: field)
        let keys = phone.commands().map(key)
        await phone.lose(comesBack: false)
        #expect(field.text.isEmpty && phone.chat.sends.error == nil)
        #expect(phone.chat.sending.map(\.text) == ["The first", "The second"])
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        field.insertText("Typed meanwhile")

        await phone.lose(comesBack: true)
        await waitUntil { phone.commandsNow().count == 2 }
        #expect(phone.commandsNow().map(key) == keys)
        #expect(phone.commandsNow().map(text) == ["The first", "The second"])
        for key in keys { phone.receive(#"{"t":"ack","key":"\#(key)","status":"\#(became.rawValue)"}"#) }
        await waitUntil { phone.chat.sending.isEmpty && phone.app.outbox.messages.isEmpty }
        #expect(phone.chat.sends.error == nil)
        #expect(field.text == "Typed meanwhile" && phone.draft == "Typed meanwhile")
        #expect(Set(phone.commands().map(key)).count == 2)
        await phone.close()
    }

    @Test(
        "A host of another version refuses it without knowing of it: it waits for one of this version, asked once more")
    func refusedByAnotherVersion() async throws {
        let phone = try await Phone()
        let field = try await phone.openChat()
        try await phone.write("The first", in: field)
        let first = key(phone.commands()[0])
        try await phone.comeBack(speaking: AppIdentity.protocolVersion + 1)
        #expect(phone.app.serverCompat == .appOlder)
        phone.receive(#"{"t":"ack","key":"\#(first)","status":"failed","error":"Another version"}"#)
        phone.receive(#"{"t":"conversations","conversations":[]}"#)

        try await phone.comeBack(speaking: AppIdentity.protocolVersion)
        await waitUntil { phone.commandsNow().map(key) == [first] }
        #expect(phone.draft.isEmpty && phone.chat.sends.error == nil)
        #expect(phone.chat.sending.map(\.text) == ["The first"])
        phone.receive(#"{"t":"ack","key":"\#(first)","status":"duplicate"}"#)
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.draft.isEmpty && phone.chat.sends.error == nil)
        await phone.close()
    }

    @Test("In the conversation by its key, it arrived: no answer is waited for")
    func storedIsArrived() async throws {
        let phone = try await Phone()
        let field = try await phone.openChat()
        try await phone.write("The first", in: field)
        let key = key(phone.commands()[0])
        await phone.lose(comesBack: true)
        phone.receive(
            #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"The first","key":"\#(key)"}],"total":1,"state":{},"unsent":[]}"#
        )
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.chat.sending.isEmpty && phone.chat.outgoing.isEmpty)
        #expect(phone.chat.sends.error == nil && phone.draft.isEmpty)
        await phone.close()
    }

    @Test("With no connection for long the words come back before what was typed since, and a retry has the same key")
    func givenUp() async throws {
        let phone = try await Phone()
        phone.app.goesAgainFor = 8
        let field = try await phone.openChat()
        try await phone.write("The first", in: field)
        try await phone.write("The second", in: field)
        let first = key(phone.commands()[0])
        await phone.lose(comesBack: false)
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        field.insertText("since")
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.draft == "The first\n\nThe second\n\nsince")
        await waitUntil { field.text == "The first\n\nThe second\n\nsince" }
        #expect(phone.chat.sending.isEmpty)
        #expect(phone.chat.sends.error == L10n.t("error.unconfirmed"))
        #expect(phone.chat.sends.message.key(for: OutgoingMessage.signature("The first", [], nil)) == first)

        // It had arrived after all, as the conversation shows: nothing is in doubt then, and what came back with others
        // stays, as no one can say any more what of it is whose.
        await phone.lose(comesBack: true)
        phone.receive(
            #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"The first","key":"\#(first)"}],"total":1,"state":{},"unsent":[]}"#
        )
        await waitUntil { phone.chat.sends.error == nil }
        #expect(field.text == "The first\n\nThe second\n\nsince" && phone.draft == field.text)
        await phone.close()
    }

    enum Known: String, CaseIterable {
        /// The conversation shows its key.
        case stored
        /// The host was asked, as after a connection to a chat that is not open.
        case asked
    }

    enum Since: String, CaseIterable { case nothing, aKey, composing, emptied }

    /// Opened long after a message was sent, with no connection: its words are back in the composer, in doubt.
    private func putBack(quote: MessageQuote? = nil) async throws -> (Phone, UITextView) {
        let outbox = Outbox()
        outbox.add(
            OutgoingMessage(
                key: "k-old", conversation: "s-1", sentAt: Date(timeIntervalSinceNow: -3600), text: "Hi there",
                quote: quote))
        let phone = try await Phone(
            outbox: outbox, connects: false, shown: ShownConnection(quiet: .zero, connecting: .zero))
        let field = try await phone.openChat()
        await waitUntil { field.text == "Hi there" }
        #expect(phone.chat.sends.error == L10n.t("error.unconfirmed"))
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        return (phone, field)
    }

    @Test(
        "Back in the composer, and then it turns out to have arrived: it leaves as it was put back, and stays once changed",
        arguments: Known.allCases, Since.allCases)
    func arrivedAfterAll(_ known: Known, _ since: Since) async throws {
        let (phone, field) = try await putBack(quote: MessageQuote(text: "It failed.", seq: 3))
        switch since {
        case .nothing: break
        case .aKey: field.insertText("!")
        case .composing: field.setMarkedText("zhong", selectedRange: NSRange(location: 5, length: 0))
        case .emptied:
            field.text = ""
            field.delegate?.textViewDidChange?(field)
        }
        let written = field.text ?? ""
        await phone.lose(comesBack: true)
        switch known {
        case .stored:
            phone.receive(
                #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"Hi there","key":"k-old"}],"total":1,"state":{},"unsent":[]}"#
            )
        case .asked:
            await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
            let question = try #require(phone.asked(.conversationsCommandsGet).first)
            #expect((question["params"] as? [String: String]) == ["id": "s-1", "key": "k-old"])
            phone.receive(#"{"t":"response","key":"\#(key(question))","result":{"received":true}}"#)
        }
        await waitUntil { phone.chat.sends.error == nil }
        #expect(phone.chat.sends.error == nil && !phone.chat.sends.message.hasLost)
        if since == .nothing {
            await waitUntil { field.text.isEmpty }
            #expect(field.text.isEmpty && phone.draft.isEmpty && phone.app.draftStore.quote(for: "s-1") == nil)
            // Other devices have the draft too.
            await waitUntil { phone.savedDraft() == "" }
            #expect(phone.savedDraft() == "")
            field.insertText("Next")
            #expect(field.text == "Next" && phone.draft == "Next")
        } else {
            #expect(field.text == written && phone.draft == written)
            #expect((field.markedTextRange != nil) == (since == .composing))
            #expect(phone.app.draftStore.quote(for: "s-1") != nil)
        }
        #expect(phone.commands().isEmpty)
        await phone.close()
    }

    @Test("Back in the composer, and it had not arrived: that is said instead of the doubt, and the words stay")
    func notArrivedAfterAll() async throws {
        let (phone, field) = try await putBack()
        await phone.lose(comesBack: true)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
        // The answer is lost too: asked again over the next connection.
        await phone.lose(comesBack: true)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 2 }
        #expect(phone.chat.sends.error == L10n.t("error.unconfirmed"))
        let question = try #require(phone.asked(.conversationsCommandsGet).last)
        phone.receive(#"{"t":"response","key":"\#(key(question))","result":{"received":false}}"#)
        await waitUntil { phone.chat.sends.error == L10n.t("error.notSentInTime") }
        #expect(phone.chat.sends.error == L10n.t("error.notSentInTime"))
        #expect(field.text == "Hi there" && phone.draft == "Hi there")
        await phone.close()
    }

    /// What the host answers for a message that a Stop or another device gave back, asked about or sent again: the host's
    /// own tests hold it to the same file (test/given-back.test.ts).
    private func givenBack(_ how: GivenBack, _ answer: String, to key: String) throws -> String {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/given-back.json")
        let all = try JSONDecoder().decode([String: [String: JSONValue]].self, from: Data(contentsOf: file))
        let result = try #require(all[how.rawValue]?[answer])
        let text = try #require(String(data: JSONEncoder().encode(result), encoding: .utf8))
        return answer == "ack"
            ? text.replacingOccurrences(of: "KEY", with: key) : #"{"t":"response","key":"\#(key)","result":\#(text)}"#
    }

    @Test(
        "Back in the composer, and it was given back to its person meanwhile: the words stay, and nothing is said to be wrong",
        arguments: [Since.nothing, .aKey, .emptied], [GivenBack.unsent, .taken])
    func givenBackMeanwhile(_ since: Since, _ how: GivenBack) async throws {
        let (phone, field) = try await putBack()
        switch since {
        case .aKey: field.insertText("!")
        case .emptied:
            field.text = ""
            field.delegate?.textViewDidChange?(field)
        default: break
        }
        let written = field.text ?? ""
        await phone.lose(comesBack: true)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
        let question = try #require(phone.asked(.conversationsCommandsGet).first)
        // An empty one is nothing to tell the host, which has none.
        await waitUntil { (phone.savedDraft() ?? "") == written }
        let before = phone.savedAt()
        phone.receive(try givenBack(how, "get", to: key(question)))
        await waitUntil { !phone.chat.sends.message.hasLost }
        #expect(!phone.chat.sends.message.hasLost)
        #expect(field.text == written && phone.draft == written)
        #expect(phone.chat.sends.error == (since == .emptied ? nil : L10n.t("composer.givenBack")))
        #expect(phone.chat.sends.saysGivenBack == (since != .emptied))
        // Only what is in the draft here need not be shown as unsent elsewhere. It is that draft's from now on, whatever
        // another device did with its own since it was put back here.
        let takes = since == .nothing && how == .unsent
        if takes {
            await waitUntil { !phone.letGo().isEmpty && phone.savedAt() > before }
        } else {
            try await Task.sleep(for: .milliseconds(100))
        }
        #expect(phone.letGo() == (takes ? [["k-old"]] : []))
        #expect((phone.savedDraft() ?? "") == written && (phone.savedAt() > before) == takes)
        #expect(phone.commands().isEmpty)
        await phone.close()
    }

    @Test("Sent again before it is known to have been given back: the words come back, and again is a new message")
    func sentAgainGivenBack() async throws {
        let (phone, field) = try await putBack()
        await phone.lose(comesBack: true)
        try await phone.press(L10n.t("composer.sendA11y"))
        await waitUntil {
            phone.commands().count == 1 && field.text.isEmpty && !phone.asked(.conversationsCommandsGet).isEmpty
        }
        #expect(phone.commands().map(key) == ["k-old"])
        // The question from before is answered too.
        let question = try #require(phone.asked(.conversationsCommandsGet).first)
        phone.receive(try givenBack(.unsent, "get", to: key(question)))
        phone.receive(try givenBack(.unsent, "ack", to: "k-old"))
        await waitUntil { phone.app.outbox.messages.isEmpty && field.text == "Hi there" }
        #expect(field.text == "Hi there" && phone.draft == "Hi there" && phone.chat.sending.isEmpty)
        #expect(phone.chat.sends.error == L10n.t("composer.givenBack"))
        await waitUntil { !phone.letGo().isEmpty && phone.savedDraft() == "Hi there" }
        #expect(phone.letGo() == [["k-old"]] && phone.savedDraft() == "Hi there")
        try await phone.press(L10n.t("composer.sendA11y"))
        await waitUntil { phone.commands().count == 2 }
        #expect(phone.commands().last.map(key) != "k-old")
        await phone.close()
    }

    @Test(
        "Sent again and given back beside a full tray: what had no room is still shown as unsent",
        arguments: [true, false])
    func givenBackBesideAFullTray(hasRoom: Bool) async throws {
        let outbox = Outbox()
        let phone = try await Phone(outbox: outbox)
        let others = phone.app.uploadLimits.maxFiles - (hasRoom ? 1 : 0)
        for n in 0..<others {
            phone.app.draftStore.appendAttachment(
                ComposerDraftStore.staged(
                    FileObject(id: "other-\(n)", name: "\(n).txt", mediaType: "text/plain", size: 1)),
                for: "s-1")
        }
        outbox.leave(
            OutgoingMessage(
                key: "k-old", conversation: "s-1", text: "Hi there",
                files: [FileObject(id: "mine", name: "mine.txt", mediaType: "text/plain", size: 1)], again: true))
        await waitUntil { phone.commands().count == 1 }
        phone.receive(try givenBack(.unsent, "ack", to: "k-old"))
        await waitUntil { outbox.messages.isEmpty }
        if hasRoom { await waitUntil { !phone.letGo().isEmpty } } else { try await Task.sleep(for: .milliseconds(100)) }
        #expect(phone.draft == "Hi there" && phone.letGo() == (hasRoom ? [["k-old"]] : []))
        await phone.close()
    }

    @Test("Sent again, and the app is closed before the answer: opened anew it has the words back")
    func sentAgainAndClosed() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let message = OutgoingMessage(key: "k-old", conversation: "s-1", text: "Hi there", again: true)
        Outbox(file: file).add(message)
        let phone = try await Phone(outbox: Outbox(file: file))
        await waitUntil { phone.commands().count == 1 }
        phone.receive(try givenBack(.taken, "ack", to: "k-old"))
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.draft == "Hi there" && phone.chat.sends.error == L10n.t("composer.givenBack"))
        await phone.close()
    }

    @Test(
        "Still on its way here, and given back there: it is let go of, as it is in that draft already",
        arguments: [60, 360])
    func onItsWayGivenBack(seconds: TimeInterval) async throws {
        let outbox = Outbox()
        outbox.add(
            OutgoingMessage(
                key: "k-old", conversation: "s-1", sentAt: Date(timeIntervalSinceNow: -seconds), text: "Hi there"))
        let phone = try await Phone(outbox: outbox)
        let isOld = seconds > phone.app.goesAgainFor
        func questions() -> [[String: Any]] { isOld ? phone.asked(.conversationsCommandsGet) : phone.commands() }
        await waitUntil { questions().count == 1 }
        let question = try #require(questions().first)
        phone.receive(try givenBack(.taken, isOld ? "get" : "ack", to: key(question)))
        await waitUntil { outbox.messages.isEmpty }
        #expect(outbox.messages.isEmpty && phone.chat.sending.isEmpty)
        #expect(phone.draft.isEmpty && phone.chat.sends.error == nil && phone.letGo().isEmpty)
        await phone.close()
    }

    @Test("It arrived, and another device wrote its draft meanwhile: that is newer than what leaves here, and stays")
    func arrivedBesideANewerDraft() async throws {
        let (phone, field) = try await putBack()
        await phone.lose(comesBack: true)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
        // Written there before the answer, and heard of here after it. That device's clock is behind this one's.
        await waitUntil { phone.savedDraft() == "Hi there" }
        let there = phone.savedAt() + 1
        let question = try #require(phone.asked(.conversationsCommandsGet).first)
        phone.receive(#"{"t":"response","key":"\#(key(question))","result":{"received":true}}"#)
        await waitUntil { phone.savedDraft() == "" }
        #expect(phone.savedDraft() == "" && phone.savedAt() < there)
        phone.receive(
            #"{"t":"draft","conversation":"s-1","text":"Taken back there","updatedAt":\#(there)}"#)
        await waitUntil { field.text == "Taken back there" }
        #expect(field.text == "Taken back there" && phone.draft == field.text)
        await phone.close()
    }

    @Test("Tried again while there is still no connection, it is in doubt as before, and that is settled over the next")
    func triedAgainOffline() async throws {
        let (phone, field) = try await putBack()
        try await phone.press(L10n.t("common.retry"))
        await waitUntil { phone.app.outbox.messages.isEmpty && field.text == "Hi there" }
        #expect(phone.chat.sends.error == L10n.t("error.unconfirmed"))
        await phone.lose(comesBack: true)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
        let question = try #require(phone.asked(.conversationsCommandsGet).first)
        phone.receive(#"{"t":"response","key":"\#(key(question))","result":{"received":false}}"#)
        await waitUntil { phone.chat.sends.error == L10n.t("error.notSentInTime") }
        #expect(phone.chat.sends.error == L10n.t("error.notSentInTime") && field.text == "Hi there")
        await phone.close()
    }

    @Test("Sent again and on its way, it is known to have arrived: the same words written since are the next message")
    func sameWordsAgain() async throws {
        let (phone, field) = try await putBack()
        await phone.lose(comesBack: true)
        try await phone.press(L10n.t("composer.sendA11y"))
        await waitUntil { phone.commands().count == 1 && field.text.isEmpty }
        #expect(phone.commands().map(key) == ["k-old"])
        field.insertText("Hi there")
        phone.receive(
            #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"Hi there","key":"k-old"}],"total":1,"state":{},"unsent":[]}"#
        )
        await waitUntil { phone.app.outbox.messages.isEmpty && !phone.chat.sends.message.hasLost }
        #expect(field.text == "Hi there" && phone.draft == "Hi there" && phone.chat.sends.error == nil)
        await phone.close()
    }

    @Test("Keys pressed before the field shows that a message left it are kept, and bring nothing of it back")
    func keysAsItLeaves() async throws {
        let (phone, field) = try await putBack()
        phone.app.draftStore.clearSubmitted(for: "s-1", expectedText: "Hi there", submittedAttachmentIds: [])
        field.insertText("o")
        field.insertText("k")
        #expect(phone.draft == "ok")
        await waitUntil { field.text == "ok" }
        #expect(field.text == "ok" && phone.draft == "ok")
        await phone.close()
    }

    @Test("A Stop is not sent again: by then another turn may run")
    func stopIsNotSentAgain() async throws {
        let phone = try await Phone()
        let stop = Task { await phone.app.sendCommand(conversation: "s-1", command: .abort) }
        await waitUntil { phone.commands().count == 1 }
        await phone.lose(comesBack: true)
        #expect(await stop.value == .unknown(L10n.t("error.transport.disconnected")))
        let after = Task { await phone.app.sendCommand(conversation: "s-1", command: .prompt(message: "next")) }
        await waitUntil { !phone.commandsNow().isEmpty }
        #expect(phone.commandsNow().map(text) == ["next"])
        phone.receive(#"{"t":"ack","key":"\#(key(phone.commandsNow()[0]))","status":"accepted"}"#)
        #expect(await after.value == .accepted)
        await phone.close()
    }

    @Test("Closed by the system before the answer, the app sends it again under its key when it is opened")
    func afterARelaunch() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let before = try await Phone(outbox: Outbox(file: file))
        let field = try await before.openChat()
        try await before.write("The first", in: field)
        let sent = key(before.commands()[0])
        await before.close()

        let phone = try await Phone(outbox: Outbox(file: file))
        #expect(phone.chat.sending.map(\.text) == ["The first"])
        await waitUntil { !phone.commands().isEmpty }
        #expect(phone.commands().map(key) == [sent] && phone.commands().map(text) == ["The first"])
        phone.receive(#"{"t":"ack","key":"\#(sent)","status":"duplicate"}"#)
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.chat.sending.isEmpty && phone.draft.isEmpty)
        #expect(Outbox(file: file).messages.isEmpty)
        await phone.close()
    }

    @Test(
        "An old one is only asked about: it arrived, or it is back in the composer, but it does not go by itself",
        arguments: [true, false])
    func old(received: Bool) async throws {
        let outbox = Outbox()
        outbox.add(
            OutgoingMessage(key: "k-old", conversation: "s-1", sentAt: Date(timeIntervalSinceNow: -3600), text: "Hi"))
        let phone = try await Phone(outbox: outbox)
        await waitUntil { phone.asked(.conversationsCommandsGet).count == 1 }
        let question = phone.asked(.conversationsCommandsGet)[0]
        #expect((question["params"] as? [String: String]) == ["id": "s-1", "key": "k-old"])
        #expect(phone.draft.isEmpty && phone.chat.sends.error == nil)
        phone.receive(#"{"t":"response","key":"\#(key(question))","result":{"received":\#(received)}}"#)
        await waitUntil { outbox.messages.isEmpty }
        #expect(phone.commands().isEmpty && phone.chat.sending.isEmpty)
        #expect(phone.draft == (received ? "" : "Hi"))
        #expect(phone.chat.sends.error == (received ? nil : L10n.t("error.notSentInTime")))
        await phone.close()
    }

    @Test("A reply on a notification that got no answer is the app's to send, as the answer to its card")
    func leftByANotification() async throws {
        let phone = try await Phone()
        phone.app.outbox.leave(
            OutgoingMessage(
                key: "k-reply", conversation: "s-1", text: "main",
                question: PushQuestion(request: "call_1", question: "Which branch?", options: ["main", "dev"])))
        await waitUntil { phone.commands().count == 1 }
        #expect(key(phone.commands()[0]) == "k-reply")
        #expect((phone.commands()[0]["command"] as? [String: Any])?["request"] as? String == "call_1")
        phone.receive(#"{"t":"ack","key":"k-reply","status":"failed","error":"Answered elsewhere"}"#)
        await waitUntil { phone.app.outbox.messages.isEmpty }
        #expect(phone.draft == "main" && phone.chat.sends.error == "Answered elsewhere")
        await phone.close()
    }

    @Test("What waits for one computer does not go to another, nor into the composer there")
    func anotherComputer() async throws {
        let phone = try await Phone()
        let field = try await phone.openChat()
        try await phone.write("For this one", in: field)
        await phone.lose(comesBack: false)
        phone.dialer.now(
            "wss://192.168.1.20:4801",
            .succeedAfter(.zero, incoming: [#"{"t":"welcome","conversations":[],"projects":[]}"#]))
        await phone.app.pair { _ in
            StoredPairing(urls: ["wss://192.168.1.20:4801"], fp: "other", token: "token", deviceId: "phone")
        }
        await waitUntil { phone.app.connectionStatus == .connected }
        #expect(phone.app.outbox.messages.isEmpty && phone.chat.sending.isEmpty)
        #expect(phone.draft.isEmpty)
        #expect(phone.commandsNow().isEmpty)
        await phone.close()
    }
}
