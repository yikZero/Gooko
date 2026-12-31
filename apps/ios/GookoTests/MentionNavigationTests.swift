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

@Suite("Launch, and leaving a finished task")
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
}

@Suite("Where things open, and what the bar's icons say")
struct TabTests {
    private func conv(
        _ id: String, kind: String, unread: Bool = false, mark: RowMark? = nil
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: id, cwd: "/tmp", project: nil, branch: nil, origin: "gooko",
            setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [],
            workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: 0, preview: nil,
            lastClientDeviceId: nil, pr: nil, mark: mark)
    }

    private func task(_ id: String, _ attention: TaskAttention, _ reason: TaskReason) -> TaskInfo {
        TaskInfo(
            id: id, userId: "u1", list: "main", title: id, attention: attention, reason: reason, createdAt: 0,
            updatedAt: 0)
    }

    @Test(
        "A notification or link opens a task among the tasks and an assistant among the assistants, known here or not")
    func place() {
        #expect(AppTab.place(of: "fix-login-797216") == .tasks)
        #expect(AppTab.place(of: "main-fix-login-797216") == .tasks)
        #expect(AppTab.place(of: "main_u1") == .assistants)
        #expect(AppTab.place(of: "assistant_u1_pip") == .assistants)
    }

    @Test("The number on the back button is what is unread in the list it goes back to")
    func unreadBeside() {
        let list = [
            conv("main_u1", kind: "main", unread: true), conv("assistant_u1_pip", kind: "assistant", unread: true),
            conv("s1", kind: "session", unread: true), conv("s2", kind: "session", unread: true),
            conv("s3", kind: "session", unread: true), conv("s4", kind: "session"),
        ]
        #expect(list.unread(beside: "main_u1", in: .assistants) == 1)
        #expect(list.unread(beside: "s1", in: .tasks) == 2)
        // A task a mention opened over an assistant's chat.
        #expect(list.unread(beside: "s1", in: .assistants) == 2)
    }

    @Test("An icon has a dot for what asks behind it, not for what is on screen, nor for a task's new reply")
    func asks() {
        let assistants = [
            conv("main", kind: "main", unread: true, mark: .new), conv("pip", kind: "assistant", mark: .needs),
        ]
        let tasks = [task("ask", .blocked, .question), task("news", .news, .reply)]
        func asks(_ open: AppTab, _ path: [HomeRoute] = [], tasks: [TaskInfo] = tasks) -> [AppTab: AlertTone] {
            AppTab.asks(open: open, path: path, assistants: assistants, tasks: tasks)
        }
        // A list on screen says it in its rows.
        #expect(asks(.assistants) == [.tasks: .waiting])
        #expect(asks(.tasks) == [.assistants: .waiting])
        // In a chat, the others still ask; the one that is open does not.
        #expect(asks(.assistants, [.conversation("main")]) == [.assistants: .waiting, .tasks: .waiting])
        #expect(asks(.assistants, [.conversation("pip")]) == [.assistants: .new, .tasks: .waiting])
        #expect(asks(.tasks, [.conversation("ask")]) == [.assistants: .waiting])
        #expect(asks(.tasks, [.project("app")]) == [.assistants: .waiting, .tasks: .waiting])
        #expect(asks(.assistants, tasks: [tasks[1]]).isEmpty)
    }
}

@Suite("The assistants, at launch and in their list")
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

    @Test("The assistants stand where the person put them, Gooko too, whichever was active last")
    func chosenOrder() {
        let list = [
            conv("main", kind: "main", updatedAt: 9, place: 2), conv("s1", kind: "session", updatedAt: 8),
            conv("pip", kind: "assistant", updatedAt: 1, place: 0),
            // Made after the person last moved one.
            conv("new", kind: "assistant", updatedAt: 7, place: 1_765_000_000_003),
            conv("biscuit", kind: "assistant", updatedAt: 3, place: 1),
        ]
        #expect(list.homeAssistants.map(\.id) == ["pip", "biscuit", "main", "new"])
        // However they come.
        #expect([list[0], list[3], list[2]].inPlace.map(\.id) == ["pip", "main", "new"])
    }

    @Test("Gooko is listed first, then the others by latest activity, no sessions or archived")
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
