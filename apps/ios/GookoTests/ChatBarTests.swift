import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The bar of a task's chat, as the page lays it out: its title between Back and the check.
@Suite("The bar of a chat", .serialized, .keyboard)
@MainActor
struct ChatBarTests {
    private struct Page: View {
        let app: AppState
        @State private var path: [HomeRoute] = [.conversation("s-1")]

        var body: some View {
            NavigationStack(path: $path) {
                Text(verbatim: "Home")
                    .navigationDestination(for: HomeRoute.self) {
                        HomeDestination(appState: app, route: $0, place: .tasks, path: $path)
                    }
            }
        }
    }

    enum Words: CaseIterable {
        case short, longBranch, longTitle, bothLong, pullRequest, done

        var title: String {
            switch self {
            case .longTitle, .bothLong, .pullRequest, .done:
                "Plan the new Home of the iPhone app, its lists and what a tap on each of them does"
            case .short, .longBranch: "Plan the new Home"
            }
        }
        var branch: String? {
            self == .short || self == .longTitle ? nil : "alice/ios-home-redesign-plan-with-lists-and-search"
        }
    }

    private static func session(
        _ id: String, _ words: Words = .short, unread: Bool = false
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: "session", title: words.title, cwd: "/tmp", project: nil, branch: words.branch,
            origin: "gooko", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
            workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: 0, preview: nil,
            lastClientDeviceId: nil,
            pr: words == .pullRequest
                ? ConversationPrSummary(number: 128, url: "https://github.com/acme/app/pull/128") : nil,
            doneAt: words == .done ? 1 : nil)
    }

    /// Where the title and the buttons are once nothing moves any more.
    private struct Bar: Equatable {
        var title = CGRect.zero
        var buttons: [CGRect] = []
        /// How wide the title says it would be with all the room there is.
        var wished: CGFloat = 0
    }

    private static func bar(in window: UIWindow) -> Bar? {
        func find(_ view: UIView) -> UINavigationBar? {
            view as? UINavigationBar ?? view.subviews.lazy.compactMap { find($0) }.first
        }
        guard let item = find(window)?.topItem, let title = item.titleView, title.window != nil else { return nil }
        let unlimited = CGSize(width: CGFloat.greatestFiniteMagnitude, height: 44)
        return Bar(
            title: title.convert(title.bounds, to: window),
            buttons: (item.leadingItemGroups + item.trailingItemGroups).flatMap(\.barButtonItems)
                .compactMap { $0.frame(in: window) },
            wished: title.sizeThatFits(unlimited).width)
    }

    private static func settled(_ window: UIWindow, buttons: Int) async throws -> Bar {
        var last: Bar?
        var since = ContinuousClock.now
        await waitUntil {
            window.layoutIfNeeded()
            let now = bar(in: window)
            if now != last { (last, since) = (now, .now) }
            return now?.buttons.count == buttons && ContinuousClock.now - since > .milliseconds(80)
        }
        return try #require(last)
    }

    @Test(
        "The title ends before the buttons and stays in the middle, however long it is and whatever is beside it",
        arguments: [CGSize(width: 402, height: 874), CGSize(width: 320, height: 568), CGSize(width: 874, height: 402)],
        [UIContentSizeCategory.large, .extraExtraExtraLarge])
    func titleBetweenButtons(_ screen: CGSize, _ type: UIContentSizeCategory) async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        app.conversations = [Self.session("s-1")]
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: screen)
        window.traitOverrides.preferredContentSizeCategory = type
        window.rootViewController = UIHostingController(rootView: Page(app: app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        for words in Words.allCases {
            // Back and forth: the bar keeps what it measured before.
            for others in [1, 120, 0] {
                app.conversations =
                    [Self.session("s-1", words)] + (0..<others).map { Self.session("other-\($0)", unread: true) }
                // Without a count Back is the system's, which is no item of the bar.
                let bar = try await Self.settled(window, buttons: others == 0 ? 1 : 2)
                let what: Comment = "\(words), \(others) unread: \(bar)"
                #expect(bar.title.width > 44, what)
                #expect(abs(bar.title.midX - screen.width / 2) < 1.5, what)
                // The bar takes the title at its word, and can go on doing so when there is less room.
                let widest = CGRect(
                    x: bar.title.midX - bar.wished / 2, y: bar.title.minY, width: bar.wished, height: bar.title.height)
                for button in bar.buttons {
                    #expect(!button.insetBy(dx: -8, dy: 0).intersects(bar.title.union(widest)), what)
                }
            }
        }
    }
}
