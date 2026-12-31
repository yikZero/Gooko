import SwiftUI
import Testing

@testable import Gooko

@MainActor
struct HomeBarTests {
    @Test("A finger lifted off the bar, or slid off either end, opens nothing; one on it opens the icon under it")
    func lettingGo() {
        let bar = HomeBarLens.LensControl(
            HomeBarLens(
                symbols: [("Assistants", .gookoFace, .gookoFaceFill), ("Tasks", .inbox, .inboxFill)],
                selected: 0,
                pill: CGSize(width: 66, height: 41), step: 86, iconSize: 21, touchRoom: 6, slack: 28,
                onPick: { _, _ in }, menu: { _ in nil }))
        bar.frame = CGRect(x: 0, y: 0, width: 156, height: 45)
        #expect(bar.index(under: CGPoint(x: 33, y: 20)) == 0)
        #expect(bar.index(under: CGPoint(x: 119, y: 20)) == 1)
        // A finger is not exact.
        #expect(bar.index(under: CGPoint(x: 119, y: -10)) == 1)
        #expect(bar.index(under: CGPoint(x: 119, y: -60)) == nil)
        #expect(bar.index(under: CGPoint(x: 119, y: 120)) == nil)
        #expect(bar.index(under: CGPoint(x: -80, y: 20)) == nil)
        #expect(bar.index(under: CGPoint(x: 240, y: 20)) == nil)
    }

    @Test("The menu of the assistants is there only when there is another to go to, with the one on screen ticked")
    func assistantMenu() throws {
        func make(_ ids: [String]) -> UIMenu? {
            AssistantMenu.make(
                assistants: ids.map {
                    ConversationInfo(
                        id: $0, kind: "assistant", title: $0, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
                        setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
                        workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 0, preview: nil,
                        lastClientDeviceId: nil, pr: nil)
                }, avatars: { _ in nil },
                open: ids.first, colorScheme: .light, onPick: { _ in })?()
        }
        #expect(make(["assistant_u1_a"]) == nil)
        let menu = try #require(make(["assistant_u1_a", "assistant_u1_b"]))
        #expect(menu.children.compactMap { ($0 as? UIAction)?.state } == [.on, .off])
    }
}
