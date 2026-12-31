import SwiftUI

extension View {
    /// Pull to refresh, on every list that has it (`scripts/line-rules.mjs` refuses `.refreshable` elsewhere).
    ///
    /// The system leaves a list where it is when what moves it back is cut off: the app goes to the background with a
    /// finger still on the list, or its page is taken off the screen while it springs back. Nothing moves it afterwards, and
    /// the spinner, which hides by how far the list is pulled, stays over the first row (iOS 27.2, a plain
    /// `UITableViewController` too). So the list is put back as it goes out of sight, where no one sees it move.
    func pullToRefresh(_ action: @escaping @MainActor @Sendable () async -> Void) -> some View {
        refreshable { await PullToRefresh.run(action) }
            .background { ListAtRest().accessibilityHidden(true) }
    }
}

@MainActor
enum PullToRefresh {
    /// Longer than a reconnect is waited for (`AppState.refresh`), much shorter than a request may take (30 s).
    static let limit: Duration = .seconds(10)

    /// Runs `action`, and returns after `limit` at the latest: the spinner goes, while what was asked for goes on and shows
    /// once it is there. A page that is left before that stops it.
    static func run(limit: Duration = limit, _ action: @escaping @MainActor @Sendable () async -> Void) async {
        let (over, end) = AsyncStream<Never>.makeStream()
        let work = Task {
            await action()
            end.finish()
        }
        let clock = Task {
            try? await Task.sleep(for: limit)
            end.finish()
        }
        await withTaskCancellationHandler {
            for await _ in over {}
        } onCancel: {
            work.cancel()
        }
        clock.cancel()
    }
}

/// Behind a list: puts it back at its top when it goes out of sight pulled down.
private struct ListAtRest: UIViewRepresentable {
    func makeUIView(context: Context) -> Watch { Watch() }

    func updateUIView(_ view: Watch, context: Context) {}

    final class Watch: UIView {
        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            NotificationCenter.default.addObserver(
                self, selector: #selector(putBack), name: UIApplication.didEnterBackgroundNotification, object: nil)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func willMove(toWindow window: UIWindow?) {
            super.willMove(toWindow: window)
            if window == nil { putBack() }
        }

        @objc private func putBack() {
            // Off the screen already, its insets are not those it comes back to.
            guard window != nil, let list else { return }
            // While a refresh is under way this has the spinner's room in it.
            let top = -list.adjustedContentInset.top
            if list.contentOffset.y < top {
                list.setContentOffset(CGPoint(x: list.contentOffset.x, y: top), animated: false)
            }
        }

        /// The list this stands behind: the nearest one with a refresh control, on this page only.
        private var list: UIScrollView? {
            func find(in view: UIView) -> UIScrollView? {
                if let list = view as? UIScrollView, list.refreshControl != nil { return list }
                return view.subviews.lazy.compactMap { find(in: $0) }.first
            }
            var above: UIView? = self
            while let view = above {
                if let list = find(in: view) { return list }
                above = view.next is UIViewController ? nil : view.superview
            }
            return nil
        }
    }
}
