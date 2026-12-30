import Foundation

/// What a system wake-up says as one line: a background command ended, a PR moved, a task was handed over, a secret was
/// answered. The server works it out (`TriggerLine`, src/shared/system-trigger.ts) and sends it with the entry or the
/// waiting message; this app only says it in the reader's language, as the desktop does (triggerWords.ts).
public enum TriggerLine: Sendable, Equatable, Codable {
    /// One background command ended. `code`: what a failed one exited with.
    case job(name: String?, code: Int?, failed: Bool)
    case jobs(count: Int, failed: Bool)
    case pr(number: Int?)
    case prs(count: Int)
    case handover(name: String, project: String?)
    case secret(name: String, cancelled: Bool)
    case secrets(count: Int)
    /// What the assistant handed out came back: all of it tasks (`ofTasks`), or another assistant's among it.
    /// `name`: the first one's title.
    case results(ofTasks: Bool, count: Int, name: String, errors: Int, stopped: Int)
    /// Anything else, by the name it came with; also a label this build does not know.
    case named(String)

    private enum CodingKeys: String, CodingKey {
        case label, name, code, failed, count, number, project, of, errors, stopped
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let name = try c.decodeIfPresent(String.self, forKey: .name)
        let failed = try c.decodeIfPresent(Bool.self, forKey: .failed) ?? false
        switch try c.decode(String.self, forKey: .label) {
        case "job": self = .job(name: name, code: try c.decodeIfPresent(Int.self, forKey: .code), failed: failed)
        case "jobs": self = .jobs(count: try c.decode(Int.self, forKey: .count), failed: failed)
        case "pr": self = .pr(number: try c.decodeIfPresent(Int.self, forKey: .number))
        case "prs": self = .prs(count: try c.decode(Int.self, forKey: .count))
        case "handover":
            self = .handover(name: name ?? "", project: try c.decodeIfPresent(String.self, forKey: .project))
        case "secret": self = .secret(name: name ?? "", cancelled: false)
        case "secret_cancelled": self = .secret(name: name ?? "", cancelled: true)
        case "secrets": self = .secrets(count: try c.decode(Int.self, forKey: .count))
        case "results":
            self = .results(
                ofTasks: try c.decode(String.self, forKey: .of) == "tasks",
                count: try c.decode(Int.self, forKey: .count),
                name: name ?? "", errors: try c.decodeIfPresent(Int.self, forKey: .errors) ?? 0,
                stopped: try c.decodeIfPresent(Int.self, forKey: .stopped) ?? 0)
        default: self = .named(name ?? "System")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .job(let name, let code, let failed):
            try c.encode("job", forKey: .label)
            try c.encodeIfPresent(name, forKey: .name)
            try c.encodeIfPresent(code, forKey: .code)
            if failed { try c.encode(true, forKey: .failed) }
        case .jobs(let count, let failed):
            try c.encode("jobs", forKey: .label)
            try c.encode(count, forKey: .count)
            if failed { try c.encode(true, forKey: .failed) }
        case .pr(let number):
            try c.encode("pr", forKey: .label)
            try c.encodeIfPresent(number, forKey: .number)
        case .prs(let count):
            try c.encode("prs", forKey: .label)
            try c.encode(count, forKey: .count)
        case .handover(let name, let project):
            try c.encode("handover", forKey: .label)
            try c.encode(name, forKey: .name)
            try c.encodeIfPresent(project, forKey: .project)
        case .secret(let name, let cancelled):
            try c.encode(cancelled ? "secret_cancelled" : "secret", forKey: .label)
            try c.encode(name, forKey: .name)
        case .secrets(let count):
            try c.encode("secrets", forKey: .label)
            try c.encode(count, forKey: .count)
        case .results(let ofTasks, let count, let name, let errors, let stopped):
            try c.encode("results", forKey: .label)
            try c.encode(ofTasks ? "tasks" : "results", forKey: .of)
            try c.encode(count, forKey: .count)
            try c.encode(name, forKey: .name)
            if errors > 0 { try c.encode(errors, forKey: .errors) }
            if stopped > 0 { try c.encode(stopped, forKey: .stopped) }
        case .named(let name):
            try c.encode("named", forKey: .label)
            try c.encode(name, forKey: .name)
        }
    }

    /// A command or a run that did not end well: marked with a dot.
    public var failed: Bool {
        switch self {
        case .job(_, _, let failed), .jobs(_, let failed): failed
        case .results(_, _, _, let errors, let stopped): errors + stopped > 0
        default: false
        }
    }

    /// The names on the line, in no language: what a search finds it by.
    public var names: [String] {
        switch self {
        case .job(let name, _, _): name.map { [$0] } ?? []
        case .pr(let number): number.map { ["#\($0)"] } ?? []
        case .handover(let name, let project): [name] + (project.map { [$0] } ?? [])
        case .secret(let name, _), .named(let name), .results(_, _, let name, _, _): [name]
        case .jobs, .prs, .secrets: []
        }
    }

    /// The line over a reply, which says how a command went and which task it is about.
    public var named: String {
        switch self {
        case .job(let name?, _, _): L10n.t("chat.trigger.job", name)
        case .jobs(let count, _): L10n.t("chat.trigger.jobs", count)
        case .results(true, 1, _, let errors, let stopped):
            L10n.t(
                errors > 0 ? "chat.trigger.taskFailed" : stopped > 0 ? "chat.trigger.taskStopped" : "chat.trigger.task")
        case .results(let ofTasks, let count, _, let errors, let stopped) where count > 1:
            Self.unfinished(
                errors + stopped, of: L10n.t(ofTasks ? "chat.trigger.tasks" : "chat.trigger.results", count))
        default: words
        }
    }

    private static func unfinished(_ count: Int, of said: String) -> String {
        count > 0 ? L10n.t("chat.trigger.resultsUnfinished", said, count) : said
    }

    public var words: String {
        switch self {
        case .job(nil, _, _):
            return L10n.t("chat.row.backgroundCommand")
        case .job(let name?, let code, let failed):
            guard failed else { return L10n.t("chat.trigger.jobEnded", name) }
            return code.map { L10n.t("chat.trigger.jobFailedCode", name, $0) } ?? L10n.t("chat.trigger.jobFailed", name)
        case .jobs(let count, let failed):
            return L10n.t(failed ? "chat.trigger.jobsFailed" : "chat.trigger.jobsEnded", count)
        case .pr(let number):
            return number.map { L10n.t("chat.trigger.prFollowNumber", $0) } ?? L10n.t("chat.row.prFollow")
        case .prs(let count):
            return L10n.t("chat.trigger.prFollowMany", count)
        case .handover(let name, let project):
            let said = L10n.t("chat.trigger.taskHandover", name)
            return project.map { "\(said) · \($0)" } ?? said
        case .secret(let name, let cancelled):
            return L10n.t(cancelled ? "chat.trigger.secretCancelled" : "chat.trigger.secretAuthorized", name)
        case .secrets(let count):
            return L10n.t("chat.trigger.secretsUpdated", count)
        case .results(let ofTasks, 1, let name, let errors, let stopped):
            let key =
                if ofTasks {
                    errors > 0
                        ? "chat.trigger.taskNamedFailed"
                        : stopped > 0 ? "chat.trigger.taskNamedStopped" : "chat.trigger.taskNamed"
                } else {
                    errors > 0
                        ? "chat.trigger.assistantFailed"
                        : stopped > 0 ? "chat.trigger.assistantStopped" : "chat.trigger.assistant"
                }
            return L10n.t(key, name)
        case .results(_, let count, let name, let errors, let stopped):
            return Self.unfinished(errors + stopped, of: L10n.t("chat.trigger.resultsNamed", count, name))
        case .named(let name):
            return name
        }
    }
}

/// A waiting message that is Gooko waking the agent (`QueuedMessage.trigger`): the trigger it will be.
public struct SystemTrigger: Codable, Sendable, Equatable {
    public let line: TriggerLine
    /// Markdown that opens under the line; empty when the line says it all.
    public let body: String

    public init(line: TriggerLine, body: String) {
        self.line = line
        self.body = body
    }
}
