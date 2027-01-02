import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The two pages one searches on, over a computer that answers when the test says.
@Suite("A search that finds nothing", .serialized)
@MainActor
struct EmptySearchTests {
    enum Place: CaseIterable { case everywhere, inChat }

    @Observable
    final class Typed {
        var search = ChatHistorySearch(text: "kayak")
    }

    private struct History: View {
        let app: AppState
        @Bindable var typed: Typed

        var body: some View {
            ChatHistorySheet(
                appState: app, conversationId: "s-1", assistantName: nil, search: $typed.search, onGoTo: { _ in })
        }
    }

    @MainActor
    private final class Page {
        let place: Place
        let app: AppState
        let socket: MockWebSocketHandle
        let window: UIWindow
        private let typed = Typed()
        private let reader: ScreenReader

        init(_ place: Place) async throws {
            self.place = place
            let url = "wss://192.168.1.10:4801"
            let host = HostInfo(
                name: "host", platform: "darwin", lanAddresses: [], publicUrls: [],
                protocol: AppIdentity.protocolVersion)
            let info = try #require(String(data: JSONEncoder().encode(host), encoding: .utf8))
            let dialer = MockDialer(behaviors: [
                url: .succeedAfter(
                    .zero, incoming: [#"{"t":"welcome","host":\#(info),"projects":[],"conversations":[],"tasks":[]}"#])
            ])
            app = AppState(
                storage: InMemoryPairingStorage(
                    pairing: StoredPairing(
                        urls: [url], fp: "fp", token: "token", deviceId: "phone-\(UUID().uuidString)", lastGoodURL: url)
                ), connection: GookoConnection(dialer: dialer), historyCache: HistoryCacheStore(databaseURL: nil))
            app.bootstrap()
            let (app, typed) = (app, typed)
            await waitUntil { app.connectionStatus == .connected }
            socket = try #require(dialer.createdSockets.last)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            window = UIWindow(windowScene: scene)
            switch place {
            case .everywhere:
                window.rootViewController = UIHostingController(
                    rootView: NavigationStack { SearchView(appState: app, search: HomeSearch(query: "kayak")) })
            case .inChat: window.rootViewController = UIHostingController(rootView: History(app: app, typed: typed))
            }
            window.makeKeyAndVisible()
            reader = try ScreenReader(window)
        }

        func type(_ text: String) throws {
            switch place {
            case .everywhere:
                func find(_ view: UIView) -> UISearchTextField? {
                    view as? UISearchTextField ?? view.subviews.lazy.compactMap { find($0) }.first
                }
                let field = try #require(find(window))
                field.text = text
                field.sendActions(for: .editingChanged)
            case .inChat: typed.search.text = text
            }
        }

        private func question(_ text: String) -> String? {
            let method: RpcMethod = place == .everywhere ? .conversationsSearch : .conversationsRecordsList
            return socket.sentTexts
                .compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
                .last {
                    $0["method"] as? String == method.rawValue
                        && ($0["params"] as? [String: Any])?["query"] as? String == text
                }?["key"] as? String
        }

        func isAsked(_ text: String) -> Bool { question(text) != nil }

        func findNothing(for text: String) async throws {
            await waitUntil { isAsked(text) }
            let key = try #require(question(text))
            let nothing =
                place == .everywhere
                ? #"{"query":"\#(text)","tookMs":1,"conversations":[],"entities":[],"messages":[]}"#
                : #"{"records":[]}"#
            socket.receive(#"{"t":"response","key":"\#(key)","result":\#(nothing)}"#)
        }

        /// The page says that nothing was found for just these words.
        func saysNothing(for text: String) -> Bool {
            // In the system's words, which have them in quotation marks.
            reader.first {
                guard !($0 is UITextField), let label = $0.accessibilityLabel, label.count > text.count,
                    let at = label.range(of: text)
                else { return false }
                return label[at.upperBound...].first?.isLetter != true
            } != nil
        }

        func close() {
            window.isHidden = true
            window.rootViewController = nil
            Task { [app] in await app.connection.stop() }
        }
    }

    @Test(
        "The words stay while one types on, and give way only to the next answer or to a long wait",
        arguments: Place.allCases)
    func typingOn(_ place: Place) async throws {
        let page = try await Page(place)
        defer { page.close() }
        try await page.findNothing(for: "kayak")
        await waitUntil { page.saysNothing(for: "kayak") }

        let typed = ContinuousClock.now
        try page.type("kayaks")
        await waitUntil { page.isAsked("kayaks") || !page.saysNothing(for: "kayak") }
        // A slow Mac may be past the wait by now, but nothing goes before it is over.
        #expect(page.saysNothing(for: "kayak") || ContinuousClock.now - typed >= .milliseconds(300))

        // No answer: the wait shows.
        await waitUntil { !page.saysNothing(for: "kayak") }
        #expect(ContinuousClock.now - typed >= .milliseconds(300))
        try await page.findNothing(for: "kayaks")
        await waitUntil { page.saysNothing(for: "kayaks") }
    }

    @Test("In a chat, what was found before is no answer for another kind, nor is a failure once it is asked again")
    func askedAnew() async {
        // Without the computer: only words have an answer then, from what this phone kept.
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil))
        let model = ChatHistoryModel()
        func load(_ search: ChatHistorySearch) async {
            await model.load(search, conversation: "s-1", appState: app)
        }
        /// Given up before it has an answer, as when the person goes on at once.
        func begin(_ search: ChatHistorySearch) async {
            let asked = Task { await load(search) }
            asked.cancel()
            await asked.value
        }
        let words = ChatHistorySearch(text: "kayak")
        await load(words)
        #expect(model.loaded == words && model.isOffline)
        await begin(ChatHistorySearch(text: "kayaks"))
        #expect(model.loaded == words)
        await begin(words)
        #expect(model.loaded == nil)

        await load(words)
        await begin(ChatHistorySearch(kind: .file))
        #expect(model.loaded == nil)
    }
}
