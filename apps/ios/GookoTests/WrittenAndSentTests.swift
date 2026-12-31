import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// What was written goes to a server that answers when the test says, or not as hoped: nothing of it is lost.
@Suite("Written, and sent", .serialized)
@MainActor
struct WrittenAndSentTests {
    /// The app, paired with a server that is only a socket, and a page of it.
    @MainActor
    private final class Phone {
        let app: AppState
        let socket: MockWebSocketHandle
        let window: UIWindow

        init(_ page: (AppState) -> some View) async throws {
            let url = "wss://192.168.1.10:4801"
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [],
                protocol: AppIdentity.protocolVersion)
            let info = try #require(String(data: JSONEncoder().encode(host), encoding: .utf8))
            let welcome = #"{"t":"welcome","host":\#(info),"projects":[],"conversations":[],"tasks":[]}"#
            let dialer = MockDialer(behaviors: [url: .succeedAfter(.zero, incoming: [welcome])])
            let defaults = try #require(UserDefaults(suiteName: "gooko.tests.sheets.\(UUID().uuidString)"))
            app = AppState(
                storage: InMemoryPairingStorage(
                    pairing: StoredPairing(
                        urls: [url], fp: "fp", token: "token", deviceId: "phone-\(UUID().uuidString)",
                        lastGoodURL: url)),
                connection: GookoConnection(dialer: dialer), historyCache: HistoryCacheStore(databaseURL: nil),
                draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0))
            app.bootstrap()
            let app = app
            await waitUntil { app.connectionStatus == .connected && app.hostInfo != nil }
            socket = try #require(dialer.createdSockets.last)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: page(app))
            window.makeKeyAndVisible()
        }

        /// The requests of `method` so far.
        func asked(_ method: RpcMethod) -> [[String: Any]] {
            socket.sentTexts
                .compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .filter { $0["method"] as? String == method.rawValue }
        }

        func answer(_ request: [String: Any], _ body: String) throws {
            let key = try #require(request["key"] as? String)
            socket.receive(#"{"t":"response","key":"\#(key)",\#(body)}"#)
        }

        /// The first of what VoiceOver would find.
        func find(_ matches: (NSObject) -> Bool) -> NSObject? {
            func look(_ it: NSObject) -> NSObject? {
                if matches(it) { return it }
                let children =
                    ((it as? UIView)?.subviews ?? []) + (it.accessibilityElements ?? []).compactMap { $0 as? NSObject }
                for child in children { if let found = look(child) { return found } }
                return nil
            }
            return look(window)
        }

        func says(_ words: String) -> Bool { find { $0.accessibilityLabel?.contains(words) == true } != nil }

        /// Once it can be used.
        func tap(_ words: String) async {
            func button() -> NSObject? {
                find {
                    $0.accessibilityLabel?.contains(words) == true && $0.accessibilityTraits.contains(.button)
                        && !$0.accessibilityTraits.contains(.notEnabled)
                }
            }
            await waitUntil { button() != nil }
            _ = button()?.accessibilityActivate()
        }

        /// Where one writes, once it has the keyboard.
        func field() async throws -> UITextView {
            func find() -> UITextView? { self.find { ($0 as? UITextView)?.isEditable == true } as? UITextView }
            await waitUntil { find() != nil }
            let field = try #require(find())
            await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
            return field
        }

        /// Whether a finger in the middle of a field reaches it.
        func hits(_ field: UIView) -> Bool {
            let middle = field.convert(CGPoint(x: field.bounds.midX, y: field.bounds.midY), to: window)
            return window.hitTest(middle, with: nil)?.isDescendant(of: field) == true
        }

        func close() async {
            window.isHidden = true
            window.rootViewController = nil
            await app.connection.stop()
        }
    }

    @Test("A task that cannot be set aside leaves the sheet as it was, with the note and why; set aside, it closes")
    func refusedLater() async throws {
        let desk = TaskDesk()
        let phone = try await Phone { app in Color.clear.taskDesk(desk, appState: app) }
        desk.toPark = TaskInfo(
            id: "s-1", userId: "u1", list: "main_u1", title: "Trips", attention: .news, reason: .idle, doneAt: nil,
            createdAt: 0, updatedAt: 0)
        func note() -> UITextField? { phone.find { $0 is UITextField } as? UITextField }
        await waitUntil { note() != nil }
        let field = try #require(note())
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        field.insertText("After the holidays")

        await phone.tap(L10n.t("tasks.park.tomorrow"))
        await waitUntil { phone.asked(.tasksPark).count == 1 }
        #expect((phone.asked(.tasksPark)[0]["params"] as? [String: Any])?["note"] as? String == "After the holidays")
        // Nothing is known yet: it is still there, and takes no other words.
        #expect(desk.toPark != nil)
        await waitUntil { note()?.isEnabled == false }
        try phone.answer(phone.asked(.tasksPark)[0], #""error":{"code":"conflict","message":"It needs you now"}"#)
        await waitUntil { phone.says("It needs you now") }
        #expect(desk.toPark != nil)
        #expect(desk.errorText == nil)
        await waitUntil { note()?.isEnabled == true }
        #expect(note()?.text == "After the holidays")

        await phone.tap(L10n.t("tasks.park.nextWeek"))
        await waitUntil { phone.asked(.tasksPark).count == 2 }
        #expect((phone.asked(.tasksPark)[1]["params"] as? [String: Any])?["note"] as? String == "After the holidays")
        #expect(desk.toPark != nil)
        try phone.answer(phone.asked(.tasksPark)[1], #""result":{}"#)
        await waitUntil { desk.toPark == nil }
        await phone.close()
    }

    private var newTask: String { ComposerDraftStore.newSessionMessageKey }

    @Test("What a new task says cannot be changed while it is being started; refused, it is there to be changed")
    func refusedStart() async throws {
        var started: [String] = []
        let phone = try await Phone { app in NewTaskSheet(appState: app) { id, _ in started.append(id) } }
        let field = try await phone.field()
        field.insertText("Plan the trip")
        await phone.tap(L10n.t("tasks.startAction"))
        await waitUntil { phone.asked(.sessionsCreate).count == 1 }
        // The keyboard is away, and a finger does not bring it back.
        await waitUntil { !field.isFirstResponder && !phone.hits(field) }
        try phone.answer(phone.asked(.sessionsCreate)[0], #""error":{"code":"conflict","message":"No room"}"#)
        await waitUntil { phone.says("No room") }
        let again = try await phone.field()
        #expect(again.text == "Plan the trip")
        #expect(phone.hits(again))
        again.insertText(" to Rome")
        #expect(phone.app.draftStore.text(for: newTask) == "Plan the trip to Rome")

        await phone.tap(L10n.t("tasks.startAction"))
        await waitUntil { phone.asked(.sessionsCreate).count == 2 }
        try phone.answer(phone.asked(.sessionsCreate)[1], #""result":{"id":"s-9"}"#)
        await waitUntil { started == ["s-9"] }
        #expect(!phone.app.draftStore.hasDraft(for: newTask))
        await phone.close()
    }

    @Test("A link for a new task that comes while one is being started opens the page again, with its words")
    func linkWhileStarting() async throws {
        let phone = try await Phone { RootTabsView(appState: $0) }
        phone.app.pendingNewTask = NewTaskLink(prompt: "First", project: nil)
        let field = try await phone.field()
        await waitUntil { field.text == "First" }
        await phone.tap(L10n.t("tasks.startAction"))
        await waitUntil { phone.asked(.sessionsCreate).count == 1 }
        phone.app.pendingNewTask = NewTaskLink(prompt: "Second", project: nil)
        try phone.answer(phone.asked(.sessionsCreate)[0], #""result":{"id":"s-9"}"#)
        await waitUntil { phone.app.pendingNewTask == nil }
        #expect(phone.app.draftStore.text(for: newTask) == "Second")
        // On the page that comes, over the chat of the task that was started, and not on the one that goes away.
        await waitUntil { phone.find { ($0 as? UITextView)?.text == "Second" && $0 !== field } != nil }
        #expect((phone.asked(.sessionsCreate)[0]["params"] as? [String: Any])?["message"] as? String == "First")
        await phone.close()
    }

    enum Pressed: CaseIterable { case justBefore, justAfter }

    @Test("A message that was refused goes back beside what is typed at that moment", arguments: Pressed.allCases)
    func typedAsAMessageIsPutBack(_ pressed: Pressed) async throws {
        let phone = try await Phone { app in
            NavigationStack {
                ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
            }
        }
        let chat = phone.app.viewModel(for: "s-1")
        let field = try await phone.field()
        field.insertText("The first")
        await phone.tap(L10n.t("composer.sendA11y"))
        func command() -> [String: Any]? {
            phone.socket.sentTexts.compactMap {
                try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
            }
            .first { ($0["command"] as? [String: Any])?["type"] as? String == "prompt" }
        }
        await waitUntil { command() != nil && field.text.isEmpty }
        let key = try #require(command()?["key"] as? String)
        await waitUntil { field.isFirstResponder || field.becomeFirstResponder() }
        field.insertText("another")
        phone.socket.receive(#"{"t":"ack","key":"\#(key)","status":"failed","error":"No room"}"#)
        if pressed == .justBefore {
            field.insertText("!")
            await waitUntil { chat.sends.error != nil }
        } else {
            while chat.sends.error == nil { await Task.yield() }
            field.insertText("!")
        }
        await waitUntil { field.text == "The first\n\nanother!" }
        #expect(phone.app.draftStore.text(for: "s-1") == "The first\n\nanother!")
        await phone.close()
    }

    @Test(
        "A key typed before the field shows what was put with its text takes nothing of either away",
        arguments: [
            ("See you t", "See you ", "See you\n\nThe first", "See you t\n\nThe first"),
            ("anothe", "another", "The first\n\nanother", "The first\n\nanothe"),
            ("a", "", "https://example.com", "https://example.com\n\na"),
            (" a", " ", "The first", "The first\n\n a"),
        ])
    func keyBeforeTheFieldShowsIt(current: String, shown: String, text: String, whole: String) {
        #expect(PasteableComposerTextView.Coordinator.typed(current, over: shown, into: text) == whole)
    }

    @Test("What is shared to a chat goes under what is typed in it at that moment", arguments: Pressed.allCases)
    func typedAsSomethingIsShared(_ pressed: Pressed) async throws {
        let phone = try await Phone { app in
            NavigationStack {
                ChatView(appState: app, conversationId: "s-1", place: .assistants, onFinished: {})
            }
        }
        let app = phone.app
        let field = try await phone.field()
        field.insertText("Look")
        app.pendingShares = [
            SharedItem(
                id: UUID().uuidString, conversationId: "s-1", text: "https://example.com", files: [], createdAt: .now)
        ]
        if pressed == .justBefore {
            field.insertText("!")
            await waitUntil { app.pendingShares.isEmpty }
        } else {
            while !app.pendingShares.isEmpty { await Task.yield() }
            field.insertText("!")
        }
        // Where the key lands says only whether the field had them already.
        let whole = ["Look!\nhttps://example.com", "Look\nhttps://example.com!"]
        await waitUntil { whole.contains(field.text) }
        #expect(app.draftStore.text(for: "s-1") == field.text)
        await phone.close()
    }
}
