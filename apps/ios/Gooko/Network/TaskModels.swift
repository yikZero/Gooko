import Foundation
import Observation

/// Where a task stands for its person (src/protocol.ts `TaskAttention`): the one place it is listed in. Worked out by
/// the server; the app only draws it. A value from a newer server reads as `quiet` (on its project, with no mark).
public enum TaskAttention: String, Codable, Sendable, CaseIterable {
    case blocked, yours, news, running, parked, quiet, done

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskAttention(rawValue: raw) ?? .quiet
    }
}

/// The one mark at the end of a row, decided by the server (src/protocol.ts `RowMark`). One from a newer server is
/// `unknown`, and is not drawn.
public enum RowMark: String, Codable, Sendable {
    case needs, running, new
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RowMark(rawValue: raw) ?? .unknown
    }

    /// The mark of what stands for several rows (a project, the assistants in a menu): one that needs the person, else a
    /// new reply. What only runs is not shown there: nothing is to be done in it.
    static func of(_ rows: [RowMark?]) -> RowMark? {
        rows.contains(.needs) ? .needs : rows.contains(.new) ? .new : nil
    }
}

/// Why a task is where it is (src/protocol.ts `TaskReason`). A value from a newer server reads as `idle`.
public enum TaskReason: String, Codable, Sendable, CaseIterable {
    case question, failed, todo, ready, woke, reply, running, parked, idle, done

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskReason(rawValue: raw) ?? .idle
    }
}

/// The few words for where a task stands, as a key to put into words (src/protocol.ts `TaskWord`): its reason, or what it
/// is busy with or waits for. One from a newer server is `unknown`, and says nothing.
public enum TaskWord: String, Codable, Sendable, CaseIterable {
    case question, failed, todo, ready, woke, reply, running, parked, idle, done
    case queued, preparing, jobs, checks, watching, pr
    case handingBack = "handing_back"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskWord(rawValue: raw) ?? .unknown
    }
}

/// What a task's row says under its title, for the app to put together (src/protocol.ts `TaskRowText`): `word: line`, or
/// the one there is, then until when, when it is looked at next, or since when it waits (ms).
public struct TaskRowText: Codable, Sendable, Equatable {
    public var word: TaskWord? = nil
    public var line: String? = nil
    public var until: Double? = nil
    public var next: Double? = nil
    public var since: Double? = nil
}

/// The numbers beside the inbox (src/protocol.ts `TaskCounts`): the tasks stopped on the person, and the replies
/// they have not read.
public struct TaskCounts: Codable, Sendable, Equatable {
    public var waiting = 0
    public var news = 0
}

/// A task as the server sends it (src/protocol.ts `TaskInfo`): a piece of work and its conversation, which are one.
/// Where it stands and what its row says (`attention`, `reason`, `word`, `row`, `mark`) are worked out by the server and never
/// set here.
public struct TaskInfo: Codable, Sendable, Equatable, Identifiable {
    public struct Resource: Codable, Sendable, Equatable, Hashable {
        public let kind: String
        public let name: String
        public var link: String? = nil
    }

    /// Its conversation's id.
    public let id: String
    public let userId: String
    /// The conversation whose list it is on: the person's Gooko or one of their assistants.
    public let list: String
    public var title: String
    public var summary: String? = nil
    public var attention: TaskAttention
    public var reason: TaskReason
    /// Where it stands, in a few words.
    public var word: TaskWord? = nil
    /// What its row says under its title.
    public var row: TaskRowText? = nil
    public var mark: RowMark? = nil
    /// What was said for its reason, which `row` words: the question, what went wrong, the to-do, the result.
    public var line: String? = nil
    /// `running`: `running`, `queued`, `preparing`, `jobs` or `handing_back`. `idle`: `watching`, `checks` or `pr`, what
    /// it waits for.
    public var activity: String? = nil
    /// The project it belongs to; none for work that is not in a project.
    public var project: String? = nil
    /// `parked`: when the person set it aside (ms), until when (ms), and their one line on why.
    public var parkedAt: Double? = nil
    public var parkUntil: Double? = nil
    public var parkNote: String? = nil
    public var resources: [Resource]? = nil
    public var doneAt: Double? = nil
    public var doneNote: String? = nil
    /// `done`: the server finished it after a week nobody touched it.
    public var auto: Bool? = nil
    public let createdAt: Double
    public let updatedAt: Double

    public var isDone: Bool { attention == .done }
}

/// Work that waits for the person to start it (src/protocol.ts `SuggestionInfo`): what a routine or an assistant noticed,
/// or (`asked`) what they asked to have noted. It becomes a task when they start it.
public struct SuggestionInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let userId: String
    /// The conversation whose list it would go on.
    public let list: String
    public let title: String
    public var why: String? = nil
    public var noticed: String? = nil
    public var plan: String? = nil
    /// The person asked to have it noted: it waits, and is never taken back by itself.
    public var asked: Bool? = nil
    /// The project it is about.
    public var project: String? = nil
    public var sourceApp: String? = nil
    public var sourceLink: String? = nil
    /// What `sourceLink` points at, as a card shows it.
    public var sourceLabel: String? = nil
    public var fromRoutine: Bool? = nil
    public let createdAt: Double
    public var expiresAt: Double? = nil
}

/// A task as a link to it (`gooko://tasks/<id>`) shows it.
struct TaskRef: Sendable, Equatable {
    let title: String
    let done: Bool
}

/// The person's tasks and waiting suggestions as the server last sent them, whole (`welcome`, then `tasks`).
@MainActor
@Observable
public final class TaskBoard {
    public private(set) var tasks: [TaskInfo] = [] {
        didSet {
            let now = Dictionary(tasks.map { ($0.id, TaskRef(title: $0.title, done: $0.isDone)) }) { first, _ in first }
            if now != refs { refs = now }
        }
    }
    public private(set) var suggestions: [SuggestionInfo] = []
    /// What a link to one of the tasks shows. Apart from `tasks`: a conversation watches it, and most of what changes there
    /// is nothing to a link.
    private(set) var refs: [String: TaskRef] = [:]
    /// The numbers beside the inbox, as the server counts them.
    public private(set) var counts = TaskCounts()
    /// Whether the lists are what a host said (now, or kept from last time): until then "no tasks" would be a guess.
    public private(set) var known = false
    /// The name a person last gave a task here.
    public var lastRename: Rename?

    public struct Rename: Equatable, Sendable {
        public let id: String
        public let title: String
    }

    @ObservationIgnored private var io: Task<Void, Never>?

    public init() {}

    private struct Cache: Codable {
        let tasks: [TaskInfo]
        let suggestions: [SuggestionInfo]
        let counts: TaskCounts?
    }

    /// What the server sent. Kept in `cache` too, so that home has its tasks at the next launch before the host answers.
    public func set(
        _ tasks: [TaskInfo], _ suggestions: [SuggestionInfo], counts: TaskCounts? = nil, cache: URL? = nil
    ) {
        self.tasks = tasks
        self.suggestions = suggestions
        self.counts = counts ?? TaskCounts()
        known = true
        guard let cache else { return }
        let kept = Cache(tasks: tasks, suggestions: suggestions, counts: counts)
        write(cache) {
            guard let data = try? JSONEncoder().encode(kept) else { return }
            try? data.write(to: cache, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// At launch: what was kept last time, until the host says what there is now.
    public func restore(_ cache: URL?) {
        guard tasks.isEmpty, suggestions.isEmpty, let cache, let data = try? Data(contentsOf: cache),
            let kept = try? JSONDecoder().decode(Cache.self, from: data)
        else { return }
        tasks = kept.tasks
        suggestions = kept.suggestions
        counts = kept.counts ?? TaskCounts()
        known = true
    }

    /// What is listed under an id: the task, or the suggestion that waits.
    public struct Row: Equatable, Sendable {
        let task: TaskInfo?
        let suggestion: SuggestionInfo?
    }

    public func row(_ id: String) -> Row {
        Row(task: tasks.first { $0.id == id }, suggestion: suggestions.first { $0.id == id })
    }

    /// Waits until the list says something else of `id` than `row`: the server sends it ahead of its answer to the
    /// request that changed it, or a moment after. Not for longer than `limit`, should there be nothing to send.
    public func moved(_ id: String, from row: Row, within limit: Duration = .seconds(2)) async {
        let deadline = ContinuousClock.now + limit
        while self.row(id) == row, ContinuousClock.now < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    /// The write under way, for whoever has to wait for it (going to the background).
    public var pendingWrite: Task<Void, Never>? { io }

    /// Unpaired: nothing on screen, nothing kept.
    public func clear(_ cache: URL?) {
        tasks = []
        suggestions = []
        counts = TaskCounts()
        known = false
        if let cache { write(cache) { try? FileManager.default.removeItem(at: cache) } }
    }

    /// One after another, so a write queued before an unpair never lands after its delete.
    private func write(_ cache: URL, _ operation: @escaping @Sendable () -> Void) {
        let previous = io
        io = Task.detached(priority: .utility) {
            await previous?.value
            operation()
        }
    }
}

extension AppState {
    public var tasks: [TaskInfo] { board.tasks }
    public var suggestions: [SuggestionInfo] { board.suggestions }
}

/// The list (the inbox tab, the desktop's page): what needs the person
/// now, what is set aside, what is done. The tasks come in the order they are listed (src/shared/task-view.ts), and where
/// each goes is their `attention`: a list here is a filter, never a sort.
public enum TaskInbox {
    /// What needs nothing from the person, a page each behind the tasks.
    public enum Shelf: String, CaseIterable, Sendable {
        case quiet, parked, done
    }

    /// The sections of what waits on the person, top to bottom: what they have to do, what is finished and only to be
    /// looked at, new replies.
    public enum Zone: String, CaseIterable, Sendable {
        case waiting, finished, news

        init?(_ task: TaskInfo) {
            switch task.attention {
            case .blocked: self = .waiting
            case .yours: self = task.reason == .ready ? .finished : .waiting
            case .news: self = .news
            default: return nil
            }
        }
    }

    /// The sections that have tasks.
    public static func sections(_ tasks: [TaskInfo]) -> [(zone: Zone, tasks: [TaskInfo])] {
        Zone.allCases.map { zone in (zone: zone, tasks: tasks.filter { Zone($0) == zone }) }
            .filter { !$0.tasks.isEmpty }
    }

    /// Where a task is listed by where it stands.
    struct Place: Equatable {
        let id: String
        let attention: TaskAttention
        let zone: Zone?
    }

    static func places(_ tasks: [TaskInfo]) -> [Place] {
        tasks.map { Place(id: $0.id, attention: $0.attention, zone: Zone($0)) }
    }

    /// What a section shows until the person asks for the rest, so that many do not push what is under them away. One is
    /// never left over alone: it takes no more room than the row that would say so.
    public static func firstFew(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.count > 4 ? Array(tasks.prefix(3)) : tasks
    }

    public static func on(_ shelf: Shelf, _ tasks: [TaskInfo]) -> [TaskInfo] {
        switch shelf {
        case .quiet: quiet(tasks)
        case .parked: parked(tasks)
        case .done: done(tasks)
        }
    }

    /// The tasks at work right now.
    public static func running(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .running }
    }

    /// Open, with nothing going on and nothing new.
    public static func quiet(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .quiet }
    }

    public static func parked(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .parked }
    }

    public static func done(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter(\.isDone)
    }
}

/// The map (the tasks by project and a project's page, the desktop's sidebar): every open task in its project, in a place that does
/// not move as it changes; only its mark does.
public enum TaskMap {
    /// The page of tasks in no project (or in one that is gone); not a project id (those are directory names).
    public static let noProjectId = ":none"

    /// A project's open tasks that are not set aside, in the server's order: the first is the one its row speaks for. Set
    /// aside ones are collected at the end; done ones are not on the map.
    public static func open(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention != .parked && !$0.isDone }
    }
}

/// When "Later" puts a task back: later today, tomorrow morning, next Monday morning, where the person is.
public struct TaskParkTimes: Equatable, Sendable {
    /// 18:00 today; none from 17:00 on, when the next sensible time is tomorrow morning.
    public let laterToday: Date?
    /// 9:00 the next day.
    public let tomorrowMorning: Date
    /// 9:00 on the day the next working week starts: the first after the region's weekend, Monday in most (a week on
    /// when that is today).
    public let nextWeek: Date

    public static func at(_ now: Date, timeZone: TimeZone = .current, locale: Locale = .current) -> TaskParkTimes {
        var cal = TaskDate.gregorianCalendar(timeZone: timeZone)
        cal.locale = locale
        let today = cal.startOfDay(for: now)
        func day(_ offset: Int, hour: Int) -> Date {
            let start = cal.date(byAdding: .day, value: offset, to: today) ?? today
            return cal.date(bySettingHour: hour, minute: 0, second: 0, of: start) ?? start
        }
        let evening = day(0, hour: 18)
        func isOff(_ offset: Int) -> Bool { cal.isDateInWeekend(day(offset, hour: 12)) }
        let toWeekStart = (1...7).first { !isOff($0) && isOff($0 - 1) } ?? 7
        return TaskParkTimes(
            laterToday: now < evening.addingTimeInterval(-3600) ? evening : nil,
            tomorrowMorning: day(1, hour: 9),
            nextWeek: day(toWeekStart, hour: 9)
        )
    }

    /// A time as `tasks.park` takes it (ms since 1970).
    public static func millis(_ date: Date) -> Double {
        (date.timeIntervalSince1970 * 1000).rounded()
    }
}

/// Gregorian `YYYY-MM-DD` date helpers in the device's current time zone, matching the server's due-date format
/// even when the user's device uses a non-Gregorian calendar (Buddhist, Japanese, Islamic, etc.).
public enum TaskDate {
    public static func gregorianCalendar(timeZone: TimeZone = .current) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal
    }
}

/// The finished tasks by when they were finished, as the "Done" page lists them.
public enum TaskDone {
    public enum Span: String, CaseIterable, Sendable {
        case today, yesterday, week, month, earlier
    }

    public struct Group: Equatable, Sendable, Identifiable {
        public let span: Span
        public let tasks: [TaskInfo]
        public var id: Span { span }
    }

    /// A page of `tasks.history.list`.
    struct Page: Decodable, Sendable {
        let tasks: [TaskInfo]
        let more: Bool
    }

    /// The pages asked for so far, with the first one asked for again. Those after it stay, so the person's place in the
    /// list does; unless so much is new that they do not join it any more.
    static func refreshed(_ pages: [TaskInfo], more: Bool, first: Page) -> (pages: [TaskInfo], more: Bool) {
        guard first.more, let last = first.tasks.last,
            let at = pages.firstIndex(where: { $0.id == last.id && $0.doneAt == last.doneAt })
        else { return (first.tasks, first.more) }
        return (first.tasks + pages[(at + 1)...], more)
    }

    /// The pages asked for so far, put right by the live list (which has the last days', and what was opened again
    /// since). Both come the most recently finished first, and the live ones are the latest. `week` and `month` are the
    /// last 7 and 30 days, today among them.
    public static func groups(pages: [TaskInfo], live: [TaskInfo], now: Date = Date(), timeZone: TimeZone = .current)
        -> [Group]
    {
        let known = Set(live.map(\.id))
        let all = TaskInbox.done(live) + pages.filter { !known.contains($0.id) }
        let cal = TaskDate.gregorianCalendar(timeZone: timeZone)
        let today = cal.startOfDay(for: now)
        func from(_ daysAgo: Int) -> Double {
            (cal.date(byAdding: .day, value: -daysAgo, to: today) ?? today).timeIntervalSince1970 * 1000
        }
        let starts: [(Span, Double)] = [
            (.today, from(0)), (.yesterday, from(1)), (.week, from(6)), (.month, from(29)),
        ]
        let bySpan = Dictionary(grouping: all) { task in
            starts.first { (task.doneAt ?? task.updatedAt) >= $0.1 }?.0 ?? .earlier
        }
        return Span.allCases.compactMap { span in bySpan[span].map { Group(span: span, tasks: $0) } }
    }
}
