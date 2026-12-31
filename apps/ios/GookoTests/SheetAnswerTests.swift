import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// A sheet that sends what was written in it, over a server that answers when the test says: it stays until then, and
/// loses nothing.
@Suite("Sheets that wait for their answer", .serialized)
@MainActor
struct SheetAnswerTests {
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

        func tap(_ words: String) async {
            await waitUntil { self.says(words) }
            _ = find { $0.accessibilityLabel?.contains(words) == true }?.accessibilityActivate()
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
}
