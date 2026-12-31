import SwiftUI
import Testing

@testable import Gooko

@MainActor
@Suite("Pull to refresh", .serialized)
struct PullToRefreshTests {
    // The page taken off the screen while its list springs back from a finger is not here: a test has no finger, and the
    // system does finish what a test moves.
    @Test("A list let go of by the system as another app opens is at its top again, its spinner gone")
    func otherApp() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                List { ForEach(0..<4) { Text("Row \($0)") } }
                    .gookoList()
                    .pullToRefresh {}
                    .navigationTitle("List")
                    .navigationBarTitleDisplayMode(.inline)
            })
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        func find(_ view: UIView) -> UIScrollView? {
            if let list = view as? UIScrollView, list.refreshControl != nil { return list }
            return view.subviews.lazy.compactMap { find($0) }.first
        }
        await waitUntil { find(window).map { $0.adjustedContentInset.top > 0 && $0.contentSize.height > 0 } ?? false }
        let list = try #require(find(window))
        let spinner = try #require(list.refreshControl)
        let top = -list.adjustedContentInset.top

        // As the system leaves it: no finger holds it, and nothing moves it back.
        list.contentOffset.y = top - 60
        #expect(!spinner.isHidden)
        NotificationCenter.default.post(
            name: UIApplication.didEnterBackgroundNotification, object: UIApplication.shared)
        #expect(list.contentOffset.y == top)
        #expect(spinner.isHidden)

        // One under way keeps the room of its spinner, or that would stand over the first row again.
        spinner.beginRefreshing()
        let refreshing = -list.adjustedContentInset.top
        #expect(refreshing < top)
        list.contentOffset.y = refreshing
        NotificationCenter.default.post(
            name: UIApplication.didEnterBackgroundNotification, object: UIApplication.shared)
        #expect(list.contentOffset.y == refreshing)
        #expect(!spinner.isHidden)
    }

    @Test("A refresh that gets no answer lets the spinner go and still finishes")
    func noAnswer() async {
        let (answer, give) = AsyncStream<Never>.makeStream()
        var stopped: Bool?
        await PullToRefresh.run(limit: .milliseconds(20)) {
            for await _ in answer {}
            stopped = Task.isCancelled
        }
        #expect(stopped == nil)
        give.finish()
        await waitUntil { stopped != nil }
        #expect(stopped == false)
    }

    @Test("A refresh stops with the page that asked for it")
    func pageLeft() async {
        var started = false
        var stopped = false
        let page = Task {
            await PullToRefresh.run {
                started = true
                try? await Task.sleep(for: .seconds(60))
                stopped = Task.isCancelled
            }
        }
        await waitUntil { started }
        page.cancel()
        await page.value
        await waitUntil { stopped }
    }
}
