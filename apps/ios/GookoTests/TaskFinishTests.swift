import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// Finishing a task from its chat: the page itself, over a server that answers when the test says.
@Suite("Finishing a task from its chat", .serialized, .keyboard)
@MainActor
struct TaskFinishTests {
    @Observable
    final class Place {
        var path: [HomeRoute] = [.project("app"), .conversation("s-1", title: "Trips")]
    }

    private struct Page: View {
        let app: AppState
        @Bindable var place: Place

        var body: some View {
            NavigationStack(path: $place.path) {
                Text(verbatim: "Home")
                    .navigationDestination(for: HomeRoute.self) {
                        HomeDestination(appState: app, route: $0, place: .tasks, path: $place.path)
                    }
            }
        }
    }

    private static func session(
        doneAt: Double? = nil, running: Bool = false, setup: String = "ready"
    ) -> ConversationInfo {
        ConversationInfo(
            id: "s-1", kind: "session", title: "Trips", cwd: "/tmp", project: "app", branch: nil, origin: "gooko",
            setup: setup, setupStage: nil, error: nil, running: running, createdAt: 0, extraDirs: [], workspaces: nil,
            model: nil, unread: false, unsentMessage: nil, updatedAt: 0, preview: nil, lastClientDeviceId: nil, pr: nil,
            doneAt: doneAt)
    }

    private static func task(_ attention: TaskAttention = .news, mark: RowMark? = nil) -> TaskInfo {
        var task = TaskInfo(
            id: "s-1", userId: "u1", list: "main_u1", title: "Trips", attention: attention, reason: .idle,
            doneAt: attention == .done ? 1 : nil, createdAt: 0, updatedAt: 0)
        task.mark = mark
        return task
    }

    private static func json(_ value: some Encodable) throws -> String {
        try #require(String(data: JSONEncoder().encode(value), encoding: .utf8))
    }

    @MainActor
    private final class Phone {
        let app: AppState
        let place = Place()
        let socket: MockWebSocketHandle
        let window: UIWindow

        init() async throws {
            let url = "wss://192.168.1.10:4801"
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [],
                protocol: AppIdentity.protocolVersion)
            let welcome = """
                {"t":"welcome","host":\(try json(host)),"projects":[],"conversations":[\(try json(session()))],
                "tasks":[\(try json(task()))]}
                """
            let dialer = MockDialer(behaviors: [url: .succeedAfter(.zero, incoming: [welcome])])
            app = AppState(
                storage: InMemoryPairingStorage(
                    pairing: StoredPairing(
                        urls: [url], fp: "fp", token: "token", deviceId: "phone-\(UUID().uuidString)",
                        lastGoodURL: url)),
                connection: GookoConnection(dialer: dialer), historyCache: HistoryCacheStore(databaseURL: nil))
            app.bootstrap()
            let app = app
            await waitUntil { app.connectionStatus == .connected && !app.tasks.isEmpty }
            socket = try #require(dialer.createdSockets.last)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: Page(app: app, place: place))
            window.makeKeyAndVisible()
        }

        /// The check at the end of the bar.
        var check: UIBarButtonItem? {
            func bar(_ view: UIView) -> UINavigationBar? {
                view as? UINavigationBar ?? view.subviews.lazy.compactMap { bar($0) }.first
            }
            return bar(window)?.topItem?.trailingItemGroups.flatMap(\.barButtonItems).last
        }

        /// What the server tells every device, whoever did it.
        func tell(_ session: ConversationInfo, _ task: TaskInfo) throws {
            socket.receive(#"{"t":"conversations_changed","conversations":[\#(try json(session))]}"#)
            socket.receive(#"{"t":"tasks","tasks":[\#(try json(task))]}"#)
        }

        /// The keys of the requests to finish the task.
        var asked: [String] {
            socket.sentTexts
                .compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .filter { $0["method"] as? String == "tasks.complete" }.compactMap { $0["key"] as? String }
        }

        func close() async {
            window.isHidden = true
            window.rootViewController = nil
            await app.connection.stop()
        }
    }

    @Test("The check can be tapped once the task has stopped, and keeps its place while it cannot")
    func whenItCanBeTapped() async throws {
        let phone = try await Phone()
        await waitUntil { phone.check?.isEnabled == true }
        for (session, task) in [
            (Self.session(running: true), Self.task(.running)), (Self.session(setup: "preparing"), Self.task(.running)),
            // Its turn is over, and it still waits for a command of its own or hands its result back.
            (Self.session(), Self.task(.running)), (Self.session(), Self.task(.yours, mark: .running)),
            (Self.session(doneAt: 1), Self.task(.done)),
        ] {
            try phone.tell(session, task)
            await waitUntil { phone.check?.isEnabled == false }
            try phone.tell(Self.session(), Self.task(.blocked))
            await waitUntil { phone.check?.isEnabled == true }
        }
        await phone.close()
    }

    @Test("A task finished elsewhere, or by itself, leaves who reads it where they are")
    func finishedElsewhere() async throws {
        let phone = try await Phone()
        await waitUntil { phone.check?.isEnabled == true }
        let before = phone.place.path
        try phone.tell(Self.session(doneAt: 1), Self.task(.done))
        await waitUntil { phone.check?.isEnabled == false }
        #expect(phone.place.path == before)
        // Nor does opening it again.
        try phone.tell(Self.session(), Self.task(.quiet))
        await waitUntil { phone.check?.isEnabled == true }
        #expect(phone.place.path == before)
        await phone.close()
    }

    @Test("The chat is left when the server has the task finished, not before; refused, it stays and says why")
    func leavesOnTheAnswer() async throws {
        let phone = try await Phone()
        let (app, place, before) = (phone.app, phone.place, phone.place.path)
        let desk = TaskDesk()
        func finish() {
            desk.done(app, "s-1") { place.path = HomeRoute.leavingFinished(place.path, task: "s-1") }
        }
        finish()
        await waitUntil { !phone.asked.isEmpty }
        let refused = try #require(phone.asked.last)
        // The button turns meanwhile, and a second tap asks nothing more.
        #expect(desk.isWaiting("s-1"))
        finish()
        #expect(place.path == before)
        phone.socket.receive(
            #"{"t":"response","key":"\#(refused)","error":{"code":"conflict","message":"Still running"}}"#)
        await waitUntil { desk.errorText != nil }
        #expect(desk.errorText?.contains("Still running") == true)
        await waitUntil { !desk.isWaiting("s-1") }
        #expect(place.path == before)

        finish()
        await waitUntil { phone.asked.last != refused }
        let key = try #require(phone.asked.last)
        // The list says so ahead of the answer.
        try phone.tell(Self.session(doneAt: 1), Self.task(.done))
        await waitUntil { app.tasks.first?.isDone == true }
        #expect(place.path == before)
        phone.socket.receive(#"{"t":"response","key":"\#(key)","result":{}}"#)
        await waitUntil { place.path == [.project("app")] }
        #expect(phone.asked == [refused, key])
        await phone.close()
    }

    @Test("Without the computer nothing is finished: the chat stays and says why")
    func withoutTheComputer() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        let desk = TaskDesk()
        var hasLeft = false
        desk.done(app, "s-1") { hasLeft = true }
        await waitUntil { desk.errorText != nil }
        #expect(!hasLeft)
    }
}
