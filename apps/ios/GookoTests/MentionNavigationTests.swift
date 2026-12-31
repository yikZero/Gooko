import Testing

@testable import Gooko

@Suite("Mention navigation")
struct MentionNavigationTests {
    @Test("A chip pushes its conversation, so Back returns to the one it was in")
    func push() {
        #expect(
            HomeRoute.afterMention([.conversation("main")], target: "assistant_biscuit") == [
                .conversation("main"), .conversation("assistant_biscuit"),
            ])
        #expect(
            HomeRoute.afterMention([.project("app"), .conversation("s1")], target: "main") == [
                .project("app"), .conversation("s1"), .conversation("main"),
            ]
        )
    }

    @Test("A conversation already in the stack is popped back to, not pushed again")
    func popBack() {
        let path: [HomeRoute] = [.conversation("main"), .conversation("assistant_biscuit")]
        #expect(HomeRoute.afterMention(path, target: "main") == [.conversation("main")])
        let deep: [HomeRoute] = [
            .project("app"), .conversation("s1", jumpSeq: 4), .conversation("main"), .conversation("assistant_biscuit"),
        ]
        #expect(HomeRoute.afterMention(deep, target: "s1") == [.project("app"), .conversation("s1", jumpSeq: 4)])
        // Back and forth never grows the stack.
        var stack: [HomeRoute] = [.conversation("main")]
        for target in ["assistant_biscuit", "main", "assistant_biscuit", "main"] {
            stack = HomeRoute.afterMention(stack, target: target)
        }
        #expect(stack == [.conversation("main")])
    }

    @Test("The conversation on screen stays as it is")
    func same() {
        let path: [HomeRoute] = [.conversation("main"), .conversation("assistant_biscuit")]
        #expect(HomeRoute.afterMention(path, target: "assistant_biscuit") == path)
        #expect(HomeRoute.afterMention([.conversation("main")], target: "main") == [.conversation("main")])
    }
}

@Suite("Launch and leaving")
struct LaunchNavigationTests {
    @Test(
        "A cold launch opens an assistant over Home, unless a notification or link is opening another, or there is none"
    )
    func launch() {
        #expect(HomeRoute.launch(assistantId: "main", pendingDeepLink: nil) == [.conversation("main")])
        #expect(HomeRoute.launch(assistantId: "main", pendingDeepLink: "s1").isEmpty)
        #expect(HomeRoute.launch(assistantId: nil, pendingDeepLink: nil).isEmpty)
    }

    @Test("A task finished from its chat leads back to where it was opened, wherever that was")
    func leavingFinished() {
        for list: [HomeRoute] in [
            [], [.project("app")], [.tasks(.parked)], [.search(HomeSearch(query: "trip"))], [.conversation("main")],
            [.project("app"), .conversation("s0")],
        ] {
            #expect(HomeRoute.leavingFinished(list + [.conversation("s1", title: "Trips")], task: "s1") == list)
        }
        // From a notification or a link there is a page under it as well: its project's, or Home itself.
        let project = HomeRoute.home(for: "s1", project: "app", isSession: true, projects: ["app"])
        #expect(HomeRoute.leavingFinished(project, task: "s1") == [.project("app")])
        let unknown = HomeRoute.home(for: "s1", project: nil, isSession: false, projects: [])
        #expect(HomeRoute.leavingFinished(unknown, task: "s1").isEmpty)
    }

    @Test("Who has gone on while a task was being finished is not taken from where they are")
    func goneOnMeanwhile() {
        for path: [HomeRoute] in [
            [], [.project("app")], [.conversation("s1"), .conversation("main")],
            [.project("app"), .conversation("s2")],
        ] {
            #expect(HomeRoute.leavingFinished(path, task: "s1") == path)
        }
    }

    @Test("Leaving the chats for another tab: back on this one is its list, under any chain of mentions")
    func leavingConversations() {
        #expect(HomeRoute.leavingConversations([.conversation("main"), .conversation("pip")]).isEmpty)
        #expect(HomeRoute.leavingConversations([.project("app"), .conversation("s1")]) == [.project("app")])
        #expect(HomeRoute.leavingConversations([.project("site")]) == [.project("site")])
    }
}

@Suite("Assistants at launch and on Home")
struct HomeAssistantsTests {
    private func conv(
        _ id: String, kind: String, updatedAt: Double = 0, setup: String = "ready",
        unread: Bool = false, mark: RowMark? = nil, place: Double? = nil
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
            setup: setup, setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
            workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: updatedAt, preview: nil,
            lastClientDeviceId: nil, pr: nil, place: place, mark: mark)
    }

    @Test("Home lists the assistants where the person put them, Gooko too, whichever was active last")
    func chosenOrder() {
        let list = [
            conv("main", kind: "main", updatedAt: 9, place: 2), conv("s1", kind: "session", updatedAt: 8),
            conv("pip", kind: "assistant", updatedAt: 1, place: 0),
            // Made after the person last moved one.
            conv("new", kind: "assistant", updatedAt: 7, place: 1_765_000_000_003),
            conv("biscuit", kind: "assistant", updatedAt: 3, place: 1),
        ]
        #expect(list.homeAssistants.map(\.id) == ["pip", "biscuit", "main", "new"])
        // Folded, Home picks which of them to show: Gooko and those with news first. They keep their order.
        #expect([list[0], list[3], list[2]].inPlace.map(\.id) == ["pip", "main", "new"])
    }

    @Test("Home lists Gooko first, then by latest activity, no sessions or archived")
    func order() {
        let list = [
            conv("pip", kind: "assistant", updatedAt: 5), conv("s1", kind: "session", updatedAt: 9),
            conv("main", kind: "main", updatedAt: 1), conv("old", kind: "assistant", updatedAt: 2, setup: "archived"),
            conv("biscuit", kind: "assistant", updatedAt: 7),
        ]
        #expect(list.homeAssistants.map(\.id) == ["main", "biscuit", "pip"])
    }

    @Test("The app opens on the assistant last talked with, whoever has news")
    func recentAssistants() {
        let assistants = [
            conv("main", kind: "main"), conv("pip", kind: "assistant", updatedAt: 9, unread: true),
            conv("biscuit", kind: "assistant", updatedAt: 1),
        ]
        var recent: [String] = []
        // Nothing opened yet: Gooko.
        #expect(RecentAssistants.launch(recent: recent, assistants: assistants) == "main")
        for id in ["main", "biscuit"] { recent = RecentAssistants.opening(id, recent) }
        #expect(RecentAssistants.launch(recent: recent, assistants: assistants) == "biscuit")
        // Opened again it moves to the front, listed once.
        recent = RecentAssistants.opening("main", recent)
        #expect(recent == ["main", "biscuit"])
        // One that is gone is passed over.
        #expect(RecentAssistants.launch(recent: ["gone", "pip"], assistants: assistants) == "pip")
    }

    @Test("A reply read here a moment ago is not new any more, a question still waits")
    func shownMark() {
        #expect(conv("a", kind: "assistant", mark: .new).shownMark == nil)
        #expect(conv("a", kind: "assistant", mark: .needs).shownMark == .needs)
    }
}
