import SwiftUI
import Testing
import UIKit

@testable import Gooko

@Suite("The computer goes while a chat is read", .serialized)
@MainActor
struct ChatConnectionNoticeTests {
    @Test("The notice moves no message as it comes and goes, and stands over what else is said there, not on it")
    func overTheMessages() async throws {
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil),
            shownConnection: ShownConnection(quiet: .zero, connecting: .zero))
        await app.handleTransportEvent(.statusChanged(.connected))
        app.conversations = [
            ConversationInfo(
                id: "s-1", kind: "session", title: "Trips", cwd: "/tmp", project: nil, branch: nil, origin: "user",
                setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
                workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 0, preview: nil,
                lastClientDeviceId: nil, pr: nil)
        ]
        let chat = app.viewModel(for: "s-1")
        chat.applySnapshot(ChatLab.snapshot("notice", LabFixture.conversation().history))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                ChatView(appState: app, conversationId: "s-1", place: .tasks, onFinished: {})
            })
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        func find(_ view: UIView) -> UICollectionView? {
            if let list = view as? UICollectionView, list.collectionViewLayout is ChatListLayout { return list }
            return view.subviews.lazy.compactMap { find($0) }.first
        }
        await waitUntil { find(window).map { $0.contentInset.top > 0 && $0.contentOffset.y > 0 } ?? false }
        let list = try #require(find(window))
        let reader = try ScreenReader(window)
        let top = list.contentInset.top
        func frame(_ words: String) -> CGRect? {
            reader.first { $0.accessibilityLabel?.contains(words) == true }?.accessibilityFrame
        }

        await app.handleTransportEvent(.statusChanged(.offline))
        let offline = ConnectionStatus.offline.displayLabel
        await waitUntil { frame(offline) != nil }
        window.layoutIfNeeded()
        #expect(list.contentInset.top == top)

        chat.applyState(
            ConversationState(organizeFailed: .init(at: 5, message: "timeout"), model: nil, thinkingLevel: nil))
        await waitUntil { (frame("timeout")?.minY ?? 0) >= (frame(offline)?.maxY ?? .infinity) }
        // Under the bar, which ends where the messages may begin.
        await waitUntil { (frame(offline)?.minY ?? 0) >= top }
        #expect(list.contentInset.top == top)

        await app.handleTransportEvent(.statusChanged(.connected))
        await waitUntil { frame(offline) == nil }
        window.layoutIfNeeded()
        #expect(list.contentInset.top == top)
    }
}
