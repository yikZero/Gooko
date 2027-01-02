import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// A notification and a link lead to a conversation while something is open over the page: it is what is seen then, and
/// nothing that was written is lost.
@Suite("Where a notification or a link leads", .serialized, .keyboard)
@MainActor
struct DestinationTests {
    /// As `GookoApp` has it.
    private struct Page: View {
        let app: AppState

        var body: some View { RootTabsView(appState: app).followsLinkedConversation(app) }
    }

    /// The app, paired with a server that is only a socket, in the chat of an assistant, or on their list with none there.
    @MainActor
    private final class Phone {
        let app: AppState
        let socket: MockWebSocketHandle
        let window: UIWindow
        let reader: ScreenReader

        private static func conversation(_ id: String, _ kind: String) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
                setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
                workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 0, preview: nil,
                lastClientDeviceId: nil, pr: nil)
        }

        init(assistant: Bool = true) async throws {
            func json(_ value: some Encodable) throws -> String {
                try #require(String(data: JSONEncoder().encode(value), encoding: .utf8))
            }
            let url = "wss://192.168.1.10:4801"
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [],
                protocol: AppIdentity.protocolVersion)
            let tasks = ["trips", "bills"].map { Self.conversation($0, "session") }
            let list = (assistant ? [Self.conversation("main_u1", "main")] : []) + tasks
            let welcome =
                #"{"t":"welcome","host":\#(try json(host)),"projects":[],"conversations":\#(try json(list)),"tasks":[]}"#
            let dialer = MockDialer(behaviors: [url: .succeedAfter(.zero, incoming: [welcome])])
            let defaults = try #require(UserDefaults(suiteName: "gooko.tests.destination.\(UUID().uuidString)"))
            app = AppState(
                storage: InMemoryPairingStorage(
                    pairing: StoredPairing(
                        urls: [url], fp: "fp", token: "token", deviceId: "phone-\(UUID().uuidString)",
                        lastGoodURL: url)),
                connection: GookoConnection(dialer: dialer), historyCache: HistoryCacheStore(databaseURL: nil),
                draftStore: ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0))
            app.bootstrap()
            let app = app
            await waitUntil { app.connectionStatus == .connected && !app.conversations.isEmpty }
            socket = try #require(dialer.createdSockets.last)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: Page(app: app))
            window.makeKeyAndVisible()
            reader = try ScreenReader(window)
            if assistant { await arrives(at: "main_u1") }
        }

        func tapNotification(_ id: String) {
            // The bridge is one for the whole process, and is the last app's that started.
            app.setupPushBridge()
            PushBridge.shared.didTapNotification(conversationId: id)
        }

        func openLink(_ link: String) throws { app.handleDeepLink(try #require(URL(string: link))) }

        var layers: [UIViewController] {
            guard let root = window.rootViewController else { return [] }
            return Array(sequence(first: root, next: \.presentedViewController).dropFirst())
        }

        /// So many layers lie over the page, and stand.
        func isCovered(by count: Int = 1) async {
            await waitUntil {
                self.layers.count == count
                    && self.layers.allSatisfy { !$0.isBeingPresented && !$0.isBeingDismissed }
            }
        }

        /// The conversation is on screen with nothing over it.
        func arrives(at id: String, sourceLocation: SourceLocation = #_sourceLocation) async {
            await waitUntil(sourceLocation: sourceLocation) {
                self.app.activeConversationId == id && self.layers.isEmpty && self.app.destination == nil
            }
        }

        func asked(_ method: RpcMethod) -> [[String: Any]] {
            socket.sentTexts
                .compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .filter { $0["method"] as? String == method.rawValue }
        }

        func answer(_ request: [String: Any], _ body: String) throws {
            let key = try #require(request["key"] as? String)
            socket.receive(#"{"t":"response","key":"\#(key)",\#(body)}"#)
        }

        /// The conversation waits on its person with a card of one question.
        func ask(in id: String) throws {
            let dock = """
                {"queue":[],"handoff":[],"notes":[],"notices":[],"attention":[{"id":"ask-\(id)","kind":"question",\
                "createdAt":1,"payload":{"callId":"ask-\(id)","questions":[{"id":"q","callId":"ask-\(id)","index":0,\
                "question":"Which day?","kind":"decision","multiSelect":true,\
                "options":[{"id":"sat","title":"Saturday"},{"id":"sun","title":"Sunday"}]}]}}]}
                """
            app.viewModel(for: id).applyDock(frame: try JSONDecoder().decode(Dock.self, from: Data(dock.utf8)))
        }

        func field(saying text: String) -> UITextView? {
            reader.first { ($0 as? UITextView)?.isEditable == true && ($0 as? UITextView)?.text == text } as? UITextView
        }

        /// What is written in the sheet of a new task, which a link opened.
        func writeNewTask(_ text: String) async throws {
            try openLink("gooko://new")
            await isCovered()
            let sheet = try ScreenReader(layers[0].view)
            func find() -> UITextView? { sheet.first { ($0 as? UITextView)?.isEditable == true } as? UITextView }
            await waitUntil { find()?.isFirstResponder == true }
            find()?.insertText(text)
        }

        func close() async {
            window.isHidden = true
            window.rootViewController = nil
            await app.connection.stop()
        }
    }

    enum Way: CaseIterable {
        case notification, link
    }

    private func lead(_ phone: Phone, to id: String, by way: Way) throws {
        switch way {
        case .notification: phone.tapNotification(id)
        case .link: try phone.openLink("gooko://tasks/\(id)")
        }
    }

    enum Layer: CaseIterable {
        /// Opened by the chat, by the page under all chats, and over a sheet. (Not the photos: in a new simulator the system
        /// asks about those, over every test that comes after.)
        case search, settings, pictureOverASheet
        /// UIKit's own, which no view of SwiftUI knows of.
        case picture, share, alert
    }

    private func cover(_ phone: Phone, with layer: Layer) async throws {
        func picture() {
            let image = UIGraphicsImageRenderer(size: CGSize(width: 30, height: 20)).image { _ in }
            let viewer = ChatImageViewerController(
                appState: phone.app, items: [ChatGalleryItem(source: .pending(path: "1"), preview: image) { nil }],
                initialIndex: 0)
            phone.window.topPresenter?.present(viewer, animated: false)
        }
        switch layer {
        case .search: try await phone.reader.press(L10n.t("chat.history.title"))
        case .settings:
            // On the list of the assistants.
            if phone.app.activeConversationId != nil { try await phone.reader.press(L10n.t("home.section.assistants")) }
            try await phone.reader.press(L10n.t("settings.title"))
        case .pictureOverASheet:
            try await phone.reader.press(L10n.t("chat.history.title"))
            await phone.isCovered()
            picture()
            return await phone.isCovered(by: 2)
        case .picture: picture()
        case .share:
            phone.window.rootViewController?.present(
                UIActivityViewController(activityItems: ["Words"], applicationActivities: nil), animated: true)
        case .alert:
            phone.window.rootViewController?.present(
                UIAlertController(title: "Delete it?", message: nil, preferredStyle: .alert), animated: true)
        }
        await phone.isCovered()
    }

    @Test(
        "It is in sight at once, whatever lay over the page, and that can be opened again",
        arguments: Way.allCases, Layer.allCases)
    func overAnything(_ way: Way, _ layer: Layer) async throws {
        let phone = try await Phone(assistant: layer != .settings)
        try await cover(phone, with: layer)
        try lead(phone, to: "trips", by: way)
        await phone.arrives(at: "trips")
        // Back where it was opened, its button works.
        if layer != .settings {
            phone.tapNotification("main_u1")
            await phone.arrives(at: "main_u1")
        }
        try await cover(phone, with: layer)
        await phone.close()
    }

    @Test("One on its way up is not in the way either", arguments: Way.allCases)
    func asOneComesUp(_ way: Way) async throws {
        let phone = try await Phone()
        try await phone.reader.press(L10n.t("chat.history.title"))
        await waitUntil { phone.layers.first?.isBeingPresented == true }
        try lead(phone, to: "trips", by: way)
        await phone.arrives(at: "trips")
        await phone.close()
    }

    @Test("What a new task says is there when its sheet is opened again", arguments: Way.allCases)
    func newTaskKeepsItsWords(_ way: Way) async throws {
        let phone = try await Phone()
        try await phone.writeNewTask("Plan the trip")
        try lead(phone, to: "trips", by: way)
        await phone.arrives(at: "trips")
        try phone.openLink("gooko://new")
        await waitUntil { phone.field(saying: "Plan the trip") != nil }
        await phone.close()
    }

    @Test("What a card was filled in with is there when its conversation is opened again", arguments: Way.allCases)
    func cardKeepsItsAnswer(_ way: Way) async throws {
        let phone = try await Phone()
        phone.tapNotification("trips")
        await phone.arrives(at: "trips")
        try phone.ask(in: "trips")
        await phone.isCovered()
        let card = phone.app.viewModel(for: "trips")
        // A card takes taps from a moment after it came up.
        await waitUntil {
            _ = phone.reader.button("Sunday")?.accessibilityActivate()
            return card.decisionDraft != nil
        }
        let filled = card.decisionDraft
        try lead(phone, to: "bills", by: way)
        await phone.arrives(at: "bills")
        // Many others are opened meanwhile.
        for index in 0...AppState.maxCachedViews { _ = phone.app.viewModel(for: "other-\(index)") }
        #expect(phone.app.viewModel(for: "trips").decisionDraft == filled)
        try lead(phone, to: "trips", by: way)
        await phone.arrives(at: "trips")
        try await phone.reader.press(L10n.t("chat.decisionPending"))
        await phone.isCovered()
        #expect(phone.app.viewModel(for: "trips").decisionDraft == filled)
        await phone.close()
    }

    @Test("A notification about the question whose card is up leaves the card up")
    func aboutTheCardThatIsUp() async throws {
        let phone = try await Phone()
        phone.tapNotification("trips")
        await phone.arrives(at: "trips")
        try phone.ask(in: "trips")
        await phone.isCovered()
        let card = phone.layers.first
        phone.tapNotification("trips")
        await waitUntil { phone.app.destination == nil }
        #expect(phone.layers.first === card)
        #expect(card?.isBeingDismissed == false)
        await phone.close()
    }

    @Test(
        "The question of the conversation left does not come up over the one led to", arguments: ["bills", "main_u1"])
    func cardOfTheOneLeft(to id: String) async throws {
        let phone = try await Phone()
        phone.tapNotification("trips")
        await phone.arrives(at: "trips")
        // Asked under the task's details, it waits for them to close.
        try await phone.reader.press("trips")
        await phone.isCovered()
        try phone.ask(in: "trips")
        try await settle()
        phone.tapNotification(id)
        await phone.arrives(at: id)
        try await settle()
        #expect(phone.layers.isEmpty)
        // Not seen yet, it comes up by itself once its conversation is opened.
        phone.tapNotification("trips")
        await waitUntil { phone.app.viewModel(for: "trips").isCardUp }
        await phone.close()
    }

    @Test("The question of the conversation led to comes up over it", arguments: [Layer.search, .picture, .alert])
    func cardOfTheOneLedTo(_ layer: Layer) async throws {
        let phone = try await Phone()
        try await cover(phone, with: layer)
        phone.tapNotification("trips")
        await waitUntil { phone.app.activeConversationId == "trips" }
        // While what lay over the page still slides away.
        try phone.ask(in: "trips")
        await waitUntil { phone.app.viewModel(for: "trips").isCardUp }
        await phone.isCovered()
        await phone.close()
    }

    /// Long enough for a sheet that would come up to be there.
    private func settle() async throws { try await Task.sleep(for: .seconds(1)) }

    enum Then: CaseIterable { case closed, askedAgain }

    @Test(
        "A task that is being started is waited for: refused, its sheet says so until it is closed, or the person goes",
        arguments: Then.allCases)
    func whileATaskIsRefused(_ then: Then) async throws {
        let phone = try await Phone()
        try await phone.writeNewTask("Plan the trip")
        try await phone.reader.press(L10n.t("tasks.startAction"))
        await waitUntil { phone.asked(.sessionsCreate).count == 1 && phone.layers[0].isModalInPresentation }
        phone.tapNotification("bills")
        try phone.answer(phone.asked(.sessionsCreate)[0], #""error":{"code":"conflict","message":"No room"}"#)
        await waitUntil { phone.reader.says("No room") && !phone.layers[0].isModalInPresentation }
        try await settle()
        #expect(phone.layers.first?.isBeingDismissed == false)
        #expect(phone.app.activeConversationId == "main_u1")
        switch then {
        case .closed: phone.layers.first?.dismiss(animated: true)
        case .askedAgain: phone.tapNotification("bills")
        }
        await phone.arrives(at: "bills")
        #expect(phone.app.draftStore.text(for: ComposerDraftStore.newSessionMessageKey) == "Plan the trip")
        await phone.close()
    }

    @Test(
        "A task that is being started is waited for: started, it does not take the place of what was asked for after it"
    )
    func whileATaskStarts() async throws {
        let phone = try await Phone()
        try await phone.writeNewTask("Plan the trip")
        try await phone.reader.press(L10n.t("tasks.startAction"))
        await waitUntil { phone.asked(.sessionsCreate).count == 1 && phone.layers[0].isModalInPresentation }
        try phone.openLink("gooko://tasks/bills")
        try phone.answer(phone.asked(.sessionsCreate)[0], #""result":{"id":"trips"}"#)
        await phone.arrives(at: "bills")
        await phone.close()
    }

    @Test(
        "A link for a new task opens its sheet in place of what is open",
        arguments: [Layer.search, .settings, .picture, .alert])
    func newTaskOverASheet(_ layer: Layer) async throws {
        let phone = try await Phone(assistant: layer != .settings)
        try await cover(phone, with: layer)
        try phone.openLink("gooko://new?prompt=Plan%20the%20trip")
        await waitUntil { phone.field(saying: "Plan the trip") != nil }
        await phone.isCovered()
        await phone.close()
    }

    enum FileIs: CaseIterable { case loading, loadingInItsSheet, here }

    @Test("A file that was on its way does not open over the page led to", arguments: FileIs.allCases)
    func fileIsLeft(_ file: FileIs) async throws {
        let phone = try await Phone()
        let (arrival, arrive) = AsyncStream.makeStream(of: Void.self)
        var isOver = false
        HostFileOpener.shared.fetch(name: "report.pdf", presenter: { phone.window.topPresenter }) { _ in
            for await _ in arrival { break }
            isOver = true
        } then: {
            Issue.record("the file opened")
        }
        if file != .loading { await phone.isCovered() }
        if file == .here {
            arrive.yield()
            // Its sheet makes room for it.
            await waitUntil { phone.layers.first?.isBeingDismissed == true }
        }
        phone.tapNotification("trips")
        await phone.arrives(at: "trips")
        await waitUntil { isOver }
        try await settle()
        #expect(phone.layers.isEmpty)
        await phone.close()
    }
}
