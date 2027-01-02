import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The bar of a chat, as the page lays it out. A task's title goes from Back to the check whatever it says.
@Suite("The bar of a chat", .serialized)
@MainActor
struct ChatBarTests {
    private struct Page: View {
        let app: AppState
        @State var path: [HomeRoute]

        var body: some View {
            NavigationStack(path: $path) {
                Text(verbatim: "Home")
                    .navigationDestination(for: HomeRoute.self) {
                        HomeDestination(appState: app, route: $0, place: .tasks, path: $path)
                    }
            }
        }
    }

    /// What there is to say of the task, in the order a task goes through it.
    enum Words: CaseIterable {
        case unknown, short, pullRequest, done, long, longPullRequest, longDone

        @MainActor fileprivate var info: ConversationInfo? {
            switch self {
            case .unknown: nil
            case .short: session(title: "停下来")
            case .pullRequest: session(title: "停下来", pr: true)
            case .done: session(title: "停下来", isDone: true)
            case .long: session(title: Self.longTitle)
            case .longPullRequest: session(title: Self.longTitle, pr: true)
            case .longDone: session(title: Self.longTitle, isDone: true)
            }
        }
        private static let longTitle = "Plan the new Home of the iPhone app, its lists and what a tap does"
    }

    private static func session(
        _ id: String = "s-1", kind: String = "session", title: String, pr: Bool = false, isDone: Bool = false,
        unread: Bool = false
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: title, cwd: "/tmp", project: nil, branch: "alice/ios-home", origin: "gooko",
            setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [], workspaces: nil,
            model: nil, unread: unread, unsentMessage: nil, updatedAt: 0, preview: nil, lastClientDeviceId: nil,
            pr: pr ? ConversationPrSummary(number: 128, url: "https://github.com/acme/app/pull/128") : nil,
            doneAt: isDone ? 1 : nil)
    }

    /// Others with something unread: a count on Back, where it has one.
    private static let others = (0..<12).map { session("other-\($0)", title: "Other", unread: true) }

    private struct Bar: Equatable {
        var title = CGRect.zero
        /// The buttons of the page's own. The system's Back is none of them.
        var buttons: [CGRect] = []
        /// How wide the title says it would like to be. Once someone began to go back and did not, the bar takes it at its
        /// word.
        var wished: CGFloat = 0
        var wishesNoMore: Bool { wished < title.width + 1 }

        func isAt(_ other: Bar) -> Bool {
            func near(_ a: CGRect, _ b: CGRect) -> Bool {
                abs(a.minX - b.minX) < 0.5 && abs(a.maxX - b.maxX) < 0.5 && abs(a.minY - b.minY) < 0.5
                    && abs(a.maxY - b.maxY) < 0.5
            }
            return near(title, other.title) && buttons.count == other.buttons.count
                && zip(buttons, other.buttons).allSatisfy(near)
        }
    }

    private static func navigationBar(in view: UIView) -> UINavigationBar? {
        view as? UINavigationBar ?? view.subviews.lazy.compactMap { navigationBar(in: $0) }.first
    }

    private static func bar(in window: UIWindow) -> Bar? {
        guard let item = navigationBar(in: window)?.topItem, let title = item.titleView, title.window != nil else {
            return nil
        }
        // What the bar itself asks: another size could have another answer.
        let most = UIView.layoutFittingExpandedSize
        return Bar(
            title: title.convert(title.bounds, to: window),
            buttons: (item.leadingItemGroups + item.trailingItemGroups).flatMap(\.barButtonItems)
                .compactMap { $0.frame(in: window) },
            wished: max(title.intrinsicContentSize.width, title.sizeThatFits(most).width))
    }

    /// Once nothing moves any more.
    private static func settled(_ window: UIWindow, buttons: Int = 1) async throws -> Bar {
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

    /// Where it is in each of the next frames. Counted, as the tests beside this one can take the time of all of them.
    private static func frames(of window: UIWindow) async throws -> [Bar] {
        var seen: [Bar] = []
        for _ in 0..<12 {
            try await Task.sleep(for: .milliseconds(8))
            window.layoutIfNeeded()
            CATransaction.flush()
            seen.append(try #require(bar(in: window)))
        }
        return seen
    }

    private static func open(
        _ id: String, _ app: AppState, _ screen: CGSize = CGSize(width: 402, height: 874),
        _ type: UIContentSizeCategory = .large
    ) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: screen)
        window.traitOverrides.preferredContentSizeCategory = type
        window.rootViewController = UIHostingController(rootView: Page(app: app, path: [.conversation(id)]))
        window.makeKeyAndVisible()
        return window
    }

    @Test(
        "The title of a task reaches from Back to the check and stays there, whatever becomes known of the task",
        arguments: [CGSize(width: 402, height: 874), CGSize(width: 320, height: 568), CGSize(width: 874, height: 402)],
        [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
    func titleStays(_ screen: CGSize, _ type: UIContentSizeCategory) async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        app.conversations = Self.others
        let window = try Self.open("s-1", app, screen, type)
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        let first = try await Self.settled(window)
        let (back, check) = try await Self.ends(of: window)
        let what: Comment = "\(back) \(first.title) \(check)"
        let (before, after) = (first.title.minX - back.maxX, check.minX - first.title.maxX)
        #expect((8...16).contains(before) && abs(before - after) < 1, what)
        #expect(abs(first.title.height - 44) < 0.5, what)
        #expect(first.wishesNoMore, "\(first)")
        #expect(abs(first.title.midY - check.midY) < 1 && abs(first.title.midY - back.midY) < 1, what)

        // Back and forth: the bar keeps what it measured before.
        for words in Words.allCases + Words.allCases.reversed() {
            app.conversations = Self.others + (words.info.map { [$0] } ?? [])
            for bar in try await Self.frames(of: window) {
                #expect(bar.isAt(first), "\(words): \(bar), was \(first)")
                #expect(bar.wishesNoMore, "\(words): \(bar)")
            }
        }
    }

    @Test("Turned and turned back, the title reaches from Back to the check again")
    func turned() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        app.conversations = [Self.session(title: "停下来")]
        let window = try Self.open("s-1", app)
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        let upright = try await Self.settled(window)

        // Only the window: the phone itself would turn the other tests too.
        window.frame.size = CGSize(width: 874, height: 402)
        let lying = try await Self.settled(window)
        let (back, check) = try await Self.ends(of: window)
        let (before, after) = (lying.title.minX - back.maxX, check.minX - lying.title.maxX)
        #expect((8...16).contains(before) && abs(before - after) < 1, "\(back) \(lying.title) \(check)")
        #expect(lying.title.width > upright.title.width + 300, "\(lying)")
        #expect(lying.wishesNoMore, "\(lying)")

        window.frame.size = CGSize(width: 402, height: 874)
        let again = try await Self.settled(window)
        #expect(again.isAt(upright) && again.wishesNoMore, "\(again), was \(upright)")
    }

    /// The first and the last button of the bar: of the system's Back only what VoiceOver finds tells.
    private static func ends(of window: UIWindow) async throws -> (back: CGRect, check: CGRect) {
        let bar = try #require(navigationBar(in: window))
        let reader = try ScreenReader(bar)
        func button(_ isThere: @escaping (CGRect) -> Bool) -> CGRect? {
            reader.first {
                $0.accessibilityTraits.contains(.button) && $0.accessibilityFrame.width > 0
                    && isThere($0.accessibilityFrame)
            }?.accessibilityFrame
        }
        let middle = window.bounds.midX
        await waitUntil { button { $0.maxX < middle } != nil && button { $0.minX > middle } != nil }
        let back = try #require(button { $0.maxX < middle })
        let check = try #require(button { $0.minX > middle })
        // Of the check it tells only the icon: the glass around it is as wide as Back's.
        return (back, check.insetBy(dx: (check.width - back.width) / 2, dy: 0))
    }

    @Test("An assistant's title is in the middle before it is known whose it is, and its Back has the count")
    func assistant() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        app.conversations = Self.others
        let window = try Self.open("main_u1", app)
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        let unknown = try await Self.settled(window, buttons: 2)
        #expect(abs(unknown.title.midX - 201) < 1.5 && unknown.title.width < 150, "\(unknown)")

        app.conversations = Self.others + [Self.session("main_u1", kind: "main", title: "Gooko")]
        for bar in try await Self.frames(of: window) {
            #expect(abs(bar.title.midX - 201) < 1.5, "\(bar)")
        }
        let reader = try ScreenReader(window)
        await waitUntil { reader.says("Gooko") }
    }
}
