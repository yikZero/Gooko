import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The connection goes before the host has answered: whether it has the message is not known then, and only the host
/// says so.
@Suite("A message whose answer was lost", .serialized)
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

        init(outbox: Outbox = Outbox(), connects: Bool = true) async throws {
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [],
                protocol: AppIdentity.protocolVersion)
            let info = try #require(String(data: JSONEncoder().encode(host), encoding: .utf8))
            reachable = .succeedAfter(
                .zero, incoming: [#"{"t":"welcome","host":\#(info),"projects":[],"conversations":[],"tasks":[]}"#])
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
                draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0), outbox: outbox)
            app.bootstrap()
            let app = app
            if connects { await waitUntil { app.connectionStatus == .connected && app.hostInfo != nil } }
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

    @Test("In the conversation by its key, it arrived: no answer is waited for")
    func storedIsArrived() async throws {
        let phone = try await Phone()
        let field = try await phone.openChat()
        try await phone.write("The first", in: field)
        let key = key(phone.commands()[0])
        await phone.lose(comesBack: true)
        phone.receive(
            #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"The first","key":"\#(key)"}],"total":1,"state":{"running":false,"streaming":false},"draft":{"parts":[]},"unsent":[]}"#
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

        // It had arrived after all, as the conversation shows: nothing is in doubt then.
        await phone.lose(comesBack: true)
        phone.receive(
            #"{"t":"snapshot","conversation":"s-1","epoch":1,"seq":1,"entries":[{"seq":1,"id":"e1","kind":"user","text":"The first","key":"\#(first)"}],"total":1,"state":{"running":false,"streaming":false},"draft":{"parts":[]},"unsent":[]}"#
        )
        await waitUntil { phone.chat.sends.error == nil }
        #expect(phone.chat.sends.message.key(for: OutgoingMessage.signature("The first", [], nil)) == first)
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
