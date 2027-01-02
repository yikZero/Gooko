import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// The pages that list tasks, with the time of their window standing still: a row that slides keeps its animation until it
/// was looked at, however slow the Mac is.
@Suite("The rows of a list of tasks", .serialized)
@MainActor
struct SlidingRowsTests {
    @MainActor
    private final class Page {
        let app = AppState(
            storage: InMemoryPairingStorage(pairing: nil), historyCache: HistoryCacheStore(databaseURL: nil))
        let window: UIWindow

        init(_ tasks: [TaskInfo]?, _ page: (AppState) -> some View) async throws {
            UserDefaults.standard.removeObject(forKey: "tasks.grouping")
            if let tasks { app.board.set(tasks, []) }
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: NavigationStack { page(app) })
            window.makeKeyAndVisible()
            await waitUntil { !shape.isEmpty && !isSliding }
        }

        func close() {
            window.isHidden = true
            window.rootViewController = nil
            UserDefaults.standard.removeObject(forKey: "tasks.grouping")
        }

        private var list: UICollectionView? {
            func find(_ view: UIView) -> UICollectionView? {
                view as? UICollectionView ?? view.subviews.lazy.compactMap { find($0) }.first
            }
            return find(window)
        }

        /// How many rows each section has.
        private var shape: [Int] {
            guard let list else { return [] }
            return (0..<list.numberOfSections).map { list.numberOfItems(inSection: $0) }
        }

        private var isSliding: Bool {
            (list?.visibleCells ?? []).contains {
                $0.layer.animationKeys()?.contains { $0.hasPrefix("position") } == true
            }
        }

        /// Whether rows slide as the list becomes another one by `change`.
        func slides(_ change: () -> Void) async -> Bool {
            window.layer.timeOffset = window.layer.convertTime(CACurrentMediaTime(), from: nil)
            window.layer.speed = 0
            defer {
                window.layer.speed = 1
                window.layer.timeOffset = 0
            }
            let before = shape
            change()
            await waitUntil { shape != before }
            list?.layoutIfNeeded()
            CATransaction.flush()
            return isSliding
        }
    }

    private nonisolated static func task(_ id: String, _ attention: TaskAttention, in project: String? = nil)
        -> TaskInfo
    {
        TaskInfo(
            id: id, userId: "u1", list: "main_u1", title: "Task \(id)", attention: attention, reason: .idle,
            project: project, doneAt: attention == .done ? 1 : nil, createdAt: 0, updatedAt: 0)
    }

    private nonisolated static let some = [
        task("a", .blocked), task("b", .news), task("c", .news), task("d", .running),
    ]

    @Test(
        "A task that is finished, comes in or moves to another section slides, and so does the end of a section",
        arguments: [
            ("finished", [some[0], task("b", .done), some[2], some[3]]),
            ("came in", [some[0], task("new", .blocked)] + some[1...]),
            ("waits on the person now", [some[0], task("b", .blocked), some[2], some[3]]),
            ("the last of its section", Array(some[0...2]) + [task("d", .done)]),
            ("the last of all", [task("a", .done), task("b", .done), task("c", .done), task("d", .done)]),
        ])
    func inbox(_ what: String, _ after: [TaskInfo]) async throws {
        let page = try await Page(Self.some) { TasksView(appState: $0) }
        let slid = await page.slides { page.app.board.set(after, []) }
        #expect(slid, "\(what)")
        page.close()
    }

    @Test("The first tasks, and the same ones grouped otherwise, are simply there")
    func anotherList() async throws {
        let page = try await Page(nil) { TasksView(appState: $0) }
        let loaded = await page.slides { page.app.board.set(Self.some, []) }
        #expect(!loaded)
        let grouped = await page.slides { UserDefaults.standard.set("project", forKey: "tasks.grouping") }
        #expect(!grouped)
        page.close()
    }

    @Test("By project, a project that goes slides away also when no task has changed")
    func projects() async throws {
        let tasks = [Self.task("a", .news, in: "app"), Self.task("b", .news, in: "web"), Self.task("c", .news)]
        let page = try await Page(nil) { TasksView(appState: $0) }
        defer { page.close() }
        page.app.projects = ["app", "web"].map {
            ProjectInfo(
                id: $0, title: $0, path: "/tmp", folders: [], git: false, hasGit: false, worktree: false, base: nil,
                branchPrefix: "")
        }
        UserDefaults.standard.set("project", forKey: "tasks.grouping")
        _ = await page.slides { page.app.board.set(tasks, []) }
        let slid = await page.slides { page.app.projects.removeLast() }
        #expect(slid)
    }

    @Test("In a project, and on the pages of what is quiet, set aside or done, a task that leaves slides away too")
    func otherPages() async throws {
        let inProject = [Self.task("a", .blocked), Self.task("b", .news)]
        let project = try await Page(inProject) { ProjectSessionsView(appState: $0, projectId: TaskMap.noProjectId) }
        let left = await project.slides { project.app.board.set([inProject[1]], []) }
        #expect(left, "project")
        project.close()
        for (shelf, attention) in [(TaskInbox.Shelf.quiet, TaskAttention.quiet), (.parked, .parked), (.done, .done)] {
            let tasks = ["a", "b", "c"].map { Self.task($0, attention) }
            let page = try await Page(tasks) { TaskShelfView(appState: $0, shelf: shelf) }
            let slid = await page.slides { page.app.board.set(Array(tasks[1...]), []) }
            #expect(slid, "\(shelf)")
            page.close()
        }
    }
}
