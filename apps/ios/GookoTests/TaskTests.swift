import Foundation
import Testing

@testable import Gooko

@Suite("Tasks")
struct TaskTests {
    private func task(
        _ id: String, _ attention: TaskAttention, _ reason: TaskReason? = nil, list: String = "main_u1",
        updatedAt: Double = 0, doneAt: Double? = nil, project: String? = nil, row: TaskRowText? = nil,
        mark: RowMark? = nil
    ) -> TaskInfo {
        TaskInfo(
            id: id, userId: "u1", list: list, title: id,
            attention: attention, reason: reason ?? Self.reason(of: attention), row: row, mark: mark,
            project: project, doneAt: doneAt, createdAt: 0,
            updatedAt: updatedAt)
    }

    /// A reason the server could give for each place (the tests below set another where it matters).
    private static func reason(of attention: TaskAttention) -> TaskReason {
        switch attention {
        case .blocked: .question
        case .yours: .todo
        case .news: .reply
        case .running: .running
        case .parked: .parked
        case .quiet: .idle
        case .done: .done
        }
    }

    @Test("A mark of a newer server is not drawn, and the rest of the task is still read")
    func unknownMark() throws {
        var sent = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(task("t", .news, mark: .new))) as? [String: Any])
        sent["mark"] = "later-invention"
        let read = try JSONDecoder().decode(TaskInfo.self, from: JSONSerialization.data(withJSONObject: sent))
        #expect(read.id == "t" && read.mark == .unknown)
        #expect(read.mark?.alert == nil)
    }

    @Test("What stands for several marks: one that needs the person before a new reply, and none for what only runs")
    func markOfMany() {
        #expect(RowMark.of([.running, .new, .needs]) == .needs)
        #expect(RowMark.of([.running, nil, .new]) == .new)
        #expect(RowMark.of([.running, nil]) == nil)
    }

    @Test("A project says what goes on in it, what needs the person first; quiet, how many are open or set aside")
    func projectLine() {
        func line(_ tasks: [TaskInfo], parked: [TaskInfo] = []) -> String {
            HomeProjectItem(
                id: "app", title: "App", isProject: true, tasks: tasks, parked: parked, unreadTaskIds: []
            ).line
        }
        func said(_ keys: (String, Int)...) -> String {
            keys.map { L10n.plural($0.0, count: $0.1) }.joined(separator: L10n.t("tool.pairSeparator"))
        }
        let busy = [
            task("n", .news), task("r", .running), task("q", .quiet), task("a", .blocked), task("y", .yours),
            task("f", .yours, .ready),
        ]
        #expect(
            line(busy)
                == said(
                    ("home.project.waiting", 2), ("home.project.finished", 1), ("home.project.running", 1),
                    ("home.project.news", 1)))
        #expect(line([task("q", .quiet)], parked: [task("p", .parked)]) == said(("home.project.open", 1)))
        #expect(line([], parked: [task("p", .parked)]) == said(("home.project.parked", 1)))
        #expect(line([]) == L10n.t("home.project.empty"))
    }

    @Test("What a task's mark says: why it stopped, what keeps it busy, or that there is a new reply")
    func markWords() {
        func said(_ task: TaskInfo) -> String? { TaskText.markWord(task, listName: "") }
        #expect(said(task("t", .blocked, .failed, mark: .needs)) == L10n.t("tasks.reason.failed"))
        #expect(said(task("t", .running, mark: .running)) == L10n.t("tasks.reason.running"))
        // Their turn, and the reply that says so is not read: the row's words say whose turn it is, the mark that it is new.
        #expect(said(task("t", .yours, .ready, mark: .new)) == L10n.t("tasks.reason.reply"))
        #expect(said(task("t", .yours, .ready)) == nil)
    }

    private func session(
        _ id: String, project: String? = nil, updatedAt: Double = 0, unread: Bool = false, kind: String = "session",
        setup: String = "ready"
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: id, cwd: "/tmp", project: project, branch: nil, origin: "gooko", setup: setup,
            setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [], workspaces: nil, model: nil,
            unread: unread, unsentMessage: nil, updatedAt: updatedAt, preview: nil, lastClientDeviceId: nil, pr: nil)
    }

    @Test("For you lists what waits on the person, in the order the server sent: the app never sorts it again")
    func sections() {
        // Not by place, not by time, not by id: whatever order the server settles on is the one shown.
        let tasks = [
            task("news", .news, updatedAt: 1), task("b", .blocked, updatedAt: 2), task("run", .running),
            task("ready", .yours, .ready), task("a", .blocked, updatedAt: 9), task("yours", .yours, updatedAt: 5),
            task("later", .parked), task("fin", .done),
        ]
        let sections = TaskInbox.sections(tasks)
        #expect(sections.map(\.zone) == [.waiting, .finished, .news])
        #expect(sections.map { $0.tasks.map(\.id) } == [["b", "a", "yours"], ["ready"], ["news"]])
        #expect(TaskInbox.sections([task("r", .running), task("p", .parked), task("d", .done)]).isEmpty)
        #expect(TaskInbox.parked([task("b", .parked), task("a", .parked, updatedAt: 9)]).map(\.id) == ["b", "a"])
    }

    @Test("Many tasks are cut to the first few, never for the sake of one")
    func firstFew() {
        let news = (1...5).map { task("n\($0)", .news) }
        #expect(TaskInbox.firstFew(news).map(\.id) == ["n1", "n2", "n3"])
        #expect(TaskInbox.firstFew(Array(news.prefix(4))).count == 4)
    }

    @Test("The list keeps what runs, what is set aside and what is done out of For you; done is off the map")
    func homeGroups() {
        let tasks = [
            task("run", .running, project: "app"),
            task("ask", .blocked, project: "site"),
            task("err", .blocked, .failed, project: "app"),
            task("checks", .running, updatedAt: 4, project: "app"),
            task("held", .parked, list: "assistant_ops"),
            task("mine", .quiet),
            task("done", .done, project: "app"),
        ]
        #expect(TaskInbox.sections(tasks).flatMap(\.tasks).map(\.id) == ["ask", "err"])
        #expect(TaskInbox.running(tasks).map(\.id) == ["run", "checks"])
        #expect(TaskInbox.parked(tasks).map(\.id) == ["held"])
        #expect(TaskInbox.quiet(tasks).map(\.id) == ["mine"])
        // By where they stand, every open task has a place: none is only found in its project.
        let placed =
            TaskInbox.sections(tasks).flatMap(\.tasks) + TaskInbox.Shelf.allCases.flatMap { TaskInbox.on($0, tasks) }
        #expect(Set((placed + TaskInbox.running(tasks)).map(\.id)) == Set(tasks.map(\.id)))
        #expect(TaskInbox.done(tasks).map(\.id) == ["done"])
        // The map shows every open task but the set-aside ones, and no done one.
        #expect(TaskMap.open(tasks).map(\.id) == ["run", "ask", "err", "checks", "mine"])
    }

    @Test(
        "The projects: the most recently active first, empty ones by name, what is in none last"
    )
    func homeProjects() {
        let projects = [
            (id: "web", title: "website"), (id: "app", title: "App"), (id: "docs", title: "Docs"),
            (id: "blog", title: "Blog"),
        ]
        let tasks = [
            task("ask", .blocked, updatedAt: 5, project: "app"),
            task("news", .news, updatedAt: 2, project: "app"),
            task("run", .running, project: "app"),
            task("later", .parked, updatedAt: 9, project: "app"),
            task("gone", .quiet, project: "deleted"),
            task("loose", .quiet),
            task("fin", .done, updatedAt: 50, project: "web"),
        ]
        let conversations = [
            session("run", project: "app"), session("ask", project: "app", unread: true),
            session("news", project: "app", unread: true), session("fin", project: "web", unread: true),
            session("stray", project: nil),
        ]
        let items = HomeProjectItem.build(
            projects: projects, tasks: tasks, conversations: conversations, noProjectTitle: "No project")
        // The most recently active first, whatever the order they came in (a done task does not count); empty
        // projects are listed too, after them by name; "No project" last.
        #expect(items.map(\.id) == ["app", "blog", "docs", "web", TaskMap.noProjectId])
        #expect(items[0].tasks.map(\.id) == ["ask", "news", "run"])
        #expect(items[0].parked.map(\.id) == ["later"])
        // Not the 9 of the one set aside, which would put another task's time beside the title and move the project up.
        #expect(items[0].updatedAt == 5)
        #expect(items[0].unreadTaskIds == ["ask", "news"])
        #expect(items[1].count == 0 && items[2].count == 0 && items[3].count == 0)
        // A finished task is not on the map: nothing unread is counted for it.
        #expect(items[3].unreadTaskIds.isEmpty)
        #expect(items[4].tasks.map(\.id) == ["gone", "loose"])
        #expect(!items[4].isProject)
        // Nothing in no project: no such row.
        let tidy = HomeProjectItem.build(
            projects: projects, tasks: Array(tasks.prefix(4)), conversations: conversations,
            noProjectTitle: "No project")
        #expect(tidy.map(\.id) == ["app", "blog", "docs", "web"])
        // All of it set aside: the project still holds it.
        let resting = HomeProjectItem.build(
            projects: projects, tasks: [task("p", .parked, updatedAt: 3, project: "docs")], conversations: [],
            noProjectTitle: "No project")
        #expect(resting.map(\.id) == ["app", "blog", "docs", "web"])
        #expect(resting[2].tasks.isEmpty && resting[2].count == 1)
        // What waits on the person is nowhere else in this list: its project is not left below busier ones, nor is what is in
        // no project.
        let asking = HomeProjectItem.build(
            projects: projects,
            tasks: [
                task("busy", .running, updatedAt: 9, project: "app"),
                task("ask", .blocked, updatedAt: 2, project: "web"),
                task("loose", .blocked, updatedAt: 1),
            ], conversations: [], noProjectTitle: "No project")
        #expect(asking.map(\.id) == ["web", TaskMap.noProjectId, "app", "blog", "docs"])
    }

    @Test("A place or a reason from a newer server reads as quiet, not as a failure to read the list")
    func newerServerValues() throws {
        func decode(attention: String, reason: String, word: String = "idle") throws -> TaskInfo {
            let json = """
                {"id":"t","userId":"u1","list":"main_u1","title":"T","attention":"\(attention)",\
                "reason":"\(reason)","word":"\(word)","row":{"word":"\(word)","line":"L"},"createdAt":1,"updatedAt":1}
                """
            return try JSONDecoder().decode(TaskInfo.self, from: Data(json.utf8))
        }
        let unknown = try decode(attention: "someday", reason: "weird", word: "odd")
        #expect(unknown.attention == .quiet)
        #expect(unknown.reason == .idle)
        #expect(unknown.word == .unknown)
        #expect(unknown.row == TaskRowText(word: .unknown, line: "L"))
        let known = try decode(attention: "yours", reason: "ready")
        #expect(known.reason == .ready)
        // What the app keeps for the next launch reads back the same.
        let again = try JSONDecoder().decode(TaskInfo.self, from: JSONEncoder().encode(known))
        #expect(again == known)
        // A list from before this protocol (with `state`, no `attention`) is not read as tasks.
        let old =
            #"{"id":"t","userId":"u1","list":"l","title":"T","owner":"person","state":"up_next","priority":"low","createdAt":1,"updatedAt":1}"#
        #expect((try? JSONDecoder().decode(TaskInfo.self, from: Data(old.utf8))) == nil)
    }

    @Test("Later's times: 18:00 today, 9:00 tomorrow, 9:00 when next week starts; no later today once it is evening")
    func parkTimes() throws {
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let cal = TaskDate.gregorianCalendar(timeZone: utc)
        func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
        }
        func times(_ now: Date, _ region: String = "en_US") -> TaskParkTimes {
            TaskParkTimes.at(now, timeZone: utc, locale: Locale(identifier: region))
        }
        // Thursday morning.
        let thursday = times(at(17, 10))
        #expect(thursday.laterToday == at(17, 18))
        #expect(thursday.tomorrowMorning == at(18, 9))
        #expect(thursday.nextWeek == at(21, 9))
        // From an hour before 18:00 there is no "later today" left.
        #expect(times(at(17, 16, 59)).laterToday == at(17, 18))
        #expect(times(at(17, 17)).laterToday == nil)
        #expect(times(at(17, 22)).tomorrowMorning == at(18, 9))
        // Monday: next Monday is a week on; Sunday night: tomorrow morning and next Monday are the same.
        #expect(times(at(21, 10)).nextWeek == at(28, 9))
        let sunday = times(at(20, 23))
        #expect(sunday.tomorrowMorning == at(21, 9))
        #expect(sunday.nextWeek == at(21, 9))
        // Where the weekend is Friday and Saturday, the week starts on Sunday: the coming one, a week on when it is today.
        #expect(times(at(17, 10), "ar_EG").nextWeek == at(20, 9))
        #expect(times(at(20, 10), "ar_EG").nextWeek == at(27, 9))
        // Sent as `tasks.park` takes it: milliseconds.
        #expect(TaskParkTimes.millis(Date(timeIntervalSince1970: 1_765_000_000.5)) == 1_765_000_000_500)
    }

    @Test("The board keeps what the host last sent, for the next launch, and forgets it when unpaired")
    @MainActor
    func boardCache() async throws {
        let cache = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-board-\(UUID().uuidString).tasks")
        defer { try? FileManager.default.removeItem(at: cache) }
        let board = TaskBoard()
        board.set(
            [task("a", .parked, project: "app")], [], counts: TaskCounts(waiting: 2, news: 1), cache: cache)
        // The file is written off the main thread, at utility priority: wait for that write, not for a while (a busy
        // machine can take seconds to run it).
        await board.pendingWrite?.value
        let next = TaskBoard()
        next.restore(cache)
        #expect(next.tasks.map(\.id) == ["a"])
        #expect(next.tasks.first?.project == "app")
        #expect(next.tasks.first?.attention == .parked)
        #expect(next.counts == TaskCounts(waiting: 2, news: 1))
        // Until a host has said (or last time's list was read), "no tasks" would be a guess.
        #expect(TaskBoard().known == false)
        #expect(next.known)
        // What the host has said is not replaced by what was kept.
        let live = TaskBoard()
        live.set([task("b", .running)], [])
        live.restore(cache)
        #expect(live.tasks.map(\.id) == ["b"])
        board.clear(cache)
        await board.pendingWrite?.value
        #expect(board.tasks.isEmpty)
        #expect(board.counts == TaskCounts())
        #expect(!FileManager.default.fileExists(atPath: cache.path))
    }

    @Test("Done asked for again keeps the pages after the first, unless they do not join it any more")
    func donePages() {
        func at(_ time: Double) -> TaskInfo { task("t\(Int(time))", .done, doneAt: time) }
        let old = [at(9), at(8), at(7), at(6)]
        // One finished meanwhile, the page two long.
        let joined = TaskDone.refreshed(old, more: false, first: TaskDone.Page(tasks: [at(10), at(9)], more: true))
        #expect(joined.pages.map(\.id) == ["t10", "t9", "t8", "t7", "t6"])
        #expect(!joined.more)
        // As many new ones as a page holds: a gap, so from the start.
        let apart = TaskDone.refreshed(old, more: false, first: TaskDone.Page(tasks: [at(12), at(11)], more: true))
        #expect(apart.pages.map(\.id) == ["t12", "t11"])
        #expect(apart.more)
        // The first page is all there is.
        let all = TaskDone.refreshed(old, more: true, first: TaskDone.Page(tasks: [at(9)], more: false))
        #expect(all.pages.map(\.id) == ["t9"])
        #expect(!all.more)
    }

    @Test("What a person does to a task is sent whether or not anything waits for the answer")
    @MainActor
    func deskSends() async throws {
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        // Not connected: a request that goes out is refused, and the refusal is said.
        for send in [
            { (desk: TaskDesk) in desk.done(app, "s-1") }, { $0.act(app, .tasksReopen, "s-1") },
            { $0.request(app, .tasksPark, ["id": .string("s-1")]) { _ in } },
        ] {
            let desk = TaskDesk()
            send(desk)
            // Its row says so until the answer, and is itself again after a refusal.
            #expect(desk.isWaiting("s-1"))
            #expect(!desk.isWaiting("s-2"))
            await waitUntil { desk.errorText != nil }
            #expect(desk.errorText != nil)
            #expect(!desk.isWaiting("s-1"))
        }
    }

    @Test("What was asked of a task is under way until the list shows it, which comes after the answer")
    @MainActor
    func boardMoved() async {
        let board = TaskBoard()
        board.set([task("a", .yours), task("b", .yours)], [])
        let before = board.row("a")
        var hasMoved = false
        let wait = Task {
            await board.moved("a", from: before, within: .seconds(60))
            hasMoved = true
        }
        // Another task's change is not this one's.
        board.set([task("a", .yours), task("b", .done)], [])
        try? await Task.sleep(for: .milliseconds(150))
        #expect(!hasMoved)
        board.set([task("b", .done)], [])
        await wait.value
        #expect(hasMoved)
        // Nothing to send: it does not wait forever.
        await board.moved("b", from: board.row("b"), within: .milliseconds(10))
    }

    @Test("Keeps what the server's task samples say, with every field and with none")
    func samples() throws {
        struct Sample: Decodable {
            let name: String
            let message: JSONValue
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let all = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let sample = try #require(all.first { $0.name == "tasks" })
        guard
            case .tasks(let tasks, let suggestions, let counts) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(sample.message))
        else {
            Issue.record("not a tasks message")
            return
        }
        #expect(counts == TaskCounts(waiting: 1, news: 0))
        let full = try #require(tasks.first)
        #expect(full.attention == .parked)
        #expect(full.reason == .parked)
        #expect(full.line == "Look at the draft")
        #expect(full.activity == "checks")
        #expect(full.row?.since == 1_765_100_000_000)
        #expect(full.parkedAt == 1_765_200_000_000)
        #expect(full.parkUntil == 1_765_800_000_000)
        #expect(full.parkNote == "Dana: the numbers in section 3")
        #expect(full.auto == true)
        #expect(full.id == "s-1")
        #expect(full.resources?.map(\.name) == ["#12 Report generator", "report.md"])
        #expect(full.resources?.first?.link != nil)
        let minimal = try #require(tasks.last)
        #expect(minimal.attention == .quiet)
        #expect(minimal.reason == .idle)
        #expect(minimal.line == nil)
        #expect(minimal.parkNote == nil)
        #expect(minimal.auto == nil)
        #expect(minimal.resources == nil)

        let welcome = try #require(all.first { $0.name == "welcome, everything set" })
        guard
            case .welcome(let payload) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(welcome.message))
        else {
            Issue.record("not a welcome")
            return
        }
        #expect(payload.tasks?.map(\.id) == ["s-1", "s-2"])
        #expect(payload.tasks?.map(\.attention) == [.parked, .quiet])
        #expect(payload.suggestions?.map(\.id) == ["sug_1", "sug_2"])
        #expect(payload.taskCounts?.waiting == 2)
        #expect(payload.badge == 3)

        // Suggestions travel with the tasks: every field, and none but the ones a suggestion always has.
        let hung = try #require(suggestions.first)
        #expect(hung.title == "Review the retry change")
        #expect(hung.why == "Waiting since Monday")
        #expect(hung.plan?.contains("2. Run the tests") == true)
        #expect(hung.sourceApp == "github")
        #expect(hung.sourceLink != nil)
        #expect(hung.fromRoutine == true)
        #expect(hung.project == "app")
        #expect(hung.asked == nil)
        let bare = try #require(suggestions.last)
        #expect(bare.list == "main_u1")
        #expect(bare.why == nil)
        #expect(bare.sourceLink == nil)
        // What the person asked to have noted waits, with no time it goes at.
        #expect(bare.asked == true)
        #expect(bare.expiresAt == nil)
        // A `tasks` message from a server that has no suggestions yet reads as none.
        let old = try JSONDecoder().decode(ServerMessage.self, from: Data(#"{"t":"tasks","tasks":[]}"#.utf8))
        #expect(old == .tasks([], suggestions: []))
    }

    @Test("Every word has its text in both languages, and one from a newer server says nothing")
    func words() {
        for language in [ResolvedLanguage.en, .zhHans] {
            L10n.withLanguage(language) {
                let known = TaskWord.allCases.filter { $0 != .unknown }
                let words = known.map { TaskText.word($0, listName: "Pip") }
                #expect(words.allSatisfy { !$0.isEmpty && !$0.hasPrefix("tasks.") })
                // Each says something of its own.
                #expect(Set(words).count == known.count)
                #expect(TaskText.word(.handingBack, listName: "Pip").contains("Pip"))
            }
        }
        #expect(TaskText.word(.unknown, listName: "Pip") == "")
    }

    @Test("A row says the server's word, its line, or both, then until when; nothing when there is nothing to say")
    func rowLines() {
        let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 13, hour: 15))!
        let nowMs = now.timeIntervalSince1970 * 1000
        func line(_ row: TaskRowText?) -> String {
            let line = TaskText.line(task("t", .yours, row: row), listName: "Pip", now: now)
            return line.when.isEmpty ? line.says : "\(line.says) | \(line.when)"
        }
        L10n.withLanguage(.en) {
            #expect(line(TaskRowText(word: .woke, line: "the numbers")) == "Time’s up: the numbers")
            #expect(line(TaskRowText(word: .checks)) == "Waiting for checks")
            #expect(line(TaskRowText(line: "A or B?")) == "A or B?")
            #expect(line(TaskRowText()) == "")
            // Under a heading that says the word, the rows do not say it again.
            let replied = task("t", .yours, row: TaskRowText(word: .reply))
            #expect(TaskText.line(replied, listName: "Pip", heading: .reply, now: now).says == "")
            #expect(TaskText.line(replied, listName: "Pip", now: now).says == TaskText.word(.reply, listName: "Pip"))
            // A word this version does not know leaves the line as it is.
            #expect(line(TaskRowText(word: .unknown, line: "A or B?")) == "A or B?")
            let held = TaskRowText(line: "Dana: the numbers", until: nowMs + 2 * 3_600_000)
            #expect(line(held).hasPrefix("Dana: the numbers | Until "))
            #expect(line(TaskRowText(until: nowMs + 2 * 3_600_000)).hasPrefix("Until "))
            // A follow-up looks for it: when next.
            #expect(
                line(TaskRowText(word: .watching, next: nowMs + 2 * 3_600_000)).hasPrefix(
                    "Waiting for a result | Next check "))
            // It waits for a command: which one, and how long once that is a minute.
            let build = { (minutes: Double) in
                TaskRowText(word: .jobs, line: "Build the app", since: nowMs - minutes * 60_000)
            }
            #expect(line(build(14.9)) == "Waiting for a background job: Build the app | 14m")
            #expect(line(build(125)) == "Waiting for a background job: Build the app | 2h 5m")
            #expect(line(build(0.9)) == "Waiting for a background job: Build the app")
            // Today's time alone; another day's with its date.
            #expect(!TaskText.time(nowMs + 2 * 3_600_000, now: now).contains("Dec"))
            #expect(TaskText.time(nowMs + 3 * 86_400_000, now: now).contains("Dec"))
            // A date in another year says which.
            #expect(TaskText.time(nowMs + 30 * 86_400_000, now: now).contains("2027"))
        }
        L10n.withLanguage(.zhHans) {
            #expect(line(TaskRowText(word: .ready, line: "PR #12 已合并")) == "可完成：PR #12 已合并")
        }
    }

    @Test("Done by when: the pages asked for, put right by the live list; what was opened again is not in it")
    func doneGroups() throws {
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let cal = TaskDate.gregorianCalendar(timeZone: utc)
        let now = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 17, hour: 10)))
        func ago(days: Double) -> Double { (now.timeIntervalSince1970 - days * 86_400) * 1000 }
        let pages = [
            task("yesterday", .done, doneAt: ago(days: 0.5)), task("again", .done, doneAt: ago(days: 2)),
            task("week", .done, doneAt: ago(days: 6)), task("month", .done, doneAt: ago(days: 7)),
            task("old", .done, doneAt: ago(days: 60)),
        ]
        // Finished a moment ago, after the page was asked for; and one that is open again.
        let live = [task("now", .done, doneAt: ago(days: 0.01)), task("again", .running), pages[0]]
        let groups = TaskDone.groups(pages: pages, live: live, now: now, timeZone: utc)
        #expect(groups.map(\.span) == [.today, .yesterday, .week, .month, .earlier])
        #expect(groups.map { $0.tasks.map(\.id) } == [["now"], ["yesterday"], ["week"], ["month"], ["old"]])
    }

    @Test("Only a web address is a link to open")
    func links() {
        #expect(TaskText.webLink("https://example.com/a") != nil)
        #expect(TaskText.webLink("file:///etc/passwd") == nil)
        #expect(TaskText.webLink("javascript:alert(1)") == nil)
        #expect(TaskText.webLink(nil) == nil)
    }

    @Test("ConversationInfo.isBusy reflects running and preparing states")
    func conversationIsBusy() throws {
        func conv(running: Bool, setup: String) throws -> ConversationInfo {
            let json = """
                {"id":"s1","kind":"session","title":"T","cwd":"/tmp","origin":"desktop","setup":"\(setup)","running":\(running),"createdAt":1,"extraDirs":[],"unread":false,"updatedAt":1}
                """
            return try JSONDecoder().decode(ConversationInfo.self, from: Data(json.utf8))
        }
        #expect(try conv(running: true, setup: "ready").isBusy == true)
        #expect(try conv(running: false, setup: "preparing").isBusy == true)
        #expect(try conv(running: false, setup: "ready").isBusy == false)
        #expect(try conv(running: false, setup: "failed").isBusy == false)
    }
}
