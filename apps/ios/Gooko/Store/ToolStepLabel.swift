import Foundation

/// Names the app knows for the ids tools are given: session and assistant titles, project names.
public struct StepNames: Sendable, Equatable {
    public var session: [String: String] = [:]
    public var assistant: [String: String] = [:]
    public var project: [String: String] = [:]
    public var routine: [String: String] = [:]

    public init(
        session: [String: String] = [:], assistant: [String: String] = [:], project: [String: String] = [:],
        routine: [String: String] = [:]
    ) {
        self.session = session; self.assistant = assistant; self.project = project; self.routine = routine
    }

    public init(conversations: [ConversationInfo], assistants: [AssistantInfo], projects: [ProjectInfo]) {
        session = Dictionary(conversations.map { ($0.id, $0.title) }) { first, _ in first }
        // "main" is the person's own Gooko; it is a conversation, not an entry of the assistants list.
        assistant = Dictionary(assistants.map { ($0.id, $0.name) }) { first, _ in first }
        if let main = session["main"], assistant["main"] == nil { assistant["main"] = main }
        project = Dictionary(projects.map { ($0.id, $0.title) }) { first, _ in first }
    }

    public func name(_ ref: ToolStepLabel.Ref, _ id: String) -> String? {
        switch ref {
        case .session: session[id]
        case .assistant: assistant[id]
        case .project: project[id]
        case .routine: routine[id]
        }
    }
}

/// One quiet line for a tool call: a verb and what it acted on. The raw command stays behind the row.
/// The server words every call (`toolStepOf`, src/shared/tool-step.ts) and sends the label with it: `step` on a
/// `tool_call` part, on a running tool of a draft and on `tool_execution_start`. This app only says it in the reader's
/// language (test/fixtures/step-words.json, tool-words.json) and looks up the names of the ids it knows.
public struct ToolStepLabel: Sendable, Equatable, Codable {
    public enum Verb: String, Sendable, CaseIterable {
        case say, read, search, list, edit, write, run, script, findTool
        case checkSession, createSession, addWorktree, messageSession, stopSession
        case checkAssistant, messageAssistant, messageMember, recall, designAvatars, setIdentity,
            setAvatar, saveAssistant
        case listRoutines, saveRoutine, deleteRoutine, runRoutine, checkRuns, checkRun, notify, markTimeSensitive, ask
        case listTasks, saveTask, closeTask, suggestTask, dismissSuggestion
        case startJob, checkJobs, waitJobs, stopJob
        case checkProject, updateProject, saveProject
        case listReminders, saveReminder, deleteReminder, listEvents, saveEvent, deleteEvent
        case listShortcuts, runShortcut
        case saveSkill, deleteSkill, updateUserContext, requestSecret, listSecrets, listMcp, saveMcp, browser,
            computer, listActions, requestUpdate, followPr, unfollowPr, mcp, tool
    }
    /// What a target's id names: the app shows the name it knows (a session's title…) and falls back to the id.
    public enum Ref: String, Sendable { case session, assistant, project, routine }
    public enum Group: String, Sendable { case read, search, list }
    /// What a described command does that a description must not hide.
    public enum Risk: String, Sendable {
        case delete, kill, push, discard, github, publish, admin, system

        var words: String {
            switch self {
            case .delete: L10n.t("tool.risk.delete")
            case .kill: L10n.t("tool.risk.kill")
            case .push: L10n.t("tool.risk.push")
            case .discard: L10n.t("tool.risk.discard")
            case .github: L10n.t("tool.risk.github")
            case .publish: L10n.t("tool.risk.publish")
            case .admin: L10n.t("tool.risk.admin")
            case .system: L10n.t("tool.risk.system")
            }
        }

        /// Said only in a step's details: nearly always it ends what the same work started.
        var isRoutine: Bool { self == .kill }
    }

    /// What a call is busy with, said over a closed process block while it runs alone ("Running tests…").
    public enum Activity: String, Sendable, CaseIterable {
        case git, github, test, build, network, script, search, research, read, browse, edit, command, browser,
            computer, web, session, schedule, task, skill, config, notify, ask, generic
    }

    public let verb: Verb
    public let target: String?
    /// Where it was done: what a search went through ("src、docs"), the computer a command ran on.
    public let place: String?
    /// The target is an id of this kind.
    public let ref: Ref?
    /// The target is a name or a query, shown in quotes.
    public let quote: Bool
    /// Said before the target: an MCP server and its tool ("Slack · search channels"), or an unknown tool's name.
    public let subject: String?
    /// Adjacent finished steps of the same group are shown as one row on the desktop.
    public let group: Group?
    /// Preparation the owner need not see once it worked: looking up a tool.
    public let minor: Bool
    public let risks: [Risk]
    public let activity: Activity

    public init(
        verb: Verb, target: String? = nil, place: String? = nil, ref: Ref? = nil, quote: Bool = false,
        subject: String? = nil, group: Group? = nil, minor: Bool = false, risks: [Risk] = [],
        activity: Activity = .generic
    ) {
        self.verb = verb
        self.target = target
        self.place = place
        self.ref = ref
        self.quote = quote
        self.subject = subject
        self.group = group
        self.minor = minor
        self.risks = risks
        self.activity = activity
    }

    /// A call that came without a label: its name, as an unknown tool is said.
    public static func unlabeled(_ name: String) -> ToolStepLabel {
        ToolStepLabel(verb: .tool, subject: name.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// A label as the server sent it, nil when it is not one. A verb, risk or activity a newer server knows and this
    /// app does not reads as the plain form (an unknown tool, no risk, no activity): the row is still shown.
    public init?(wire: JSONValue?) {
        guard let record = wire?.objectValue, let verb = record["verb"]?.stringValue else { return nil }
        self.init(
            verb: Verb(rawValue: verb) ?? .tool,
            target: record["target"]?.stringValue,
            place: record["where"]?.stringValue,
            ref: record["ref"]?.stringValue.flatMap(Ref.init(rawValue:)),
            quote: record["quote"]?.boolValue ?? false,
            subject: record["subject"]?.stringValue,
            group: record["group"]?.stringValue.flatMap(Group.init(rawValue:)),
            minor: record["minor"]?.boolValue ?? false,
            risks: (record["risks"]?.arrayValue ?? []).compactMap { $0.stringValue.flatMap(Risk.init(rawValue:)) },
            activity: record["activity"]?.stringValue.flatMap(Activity.init(rawValue:)) ?? .generic
        )
    }

    /// The label as it goes on the wire: no field that says nothing.
    public var wire: JSONValue {
        var record: [String: JSONValue] = ["verb": .string(verb.rawValue), "activity": .string(activity.rawValue)]
        if let target { record["target"] = .string(target) }
        if let place { record["where"] = .string(place) }
        if let ref { record["ref"] = .string(ref.rawValue) }
        if quote { record["quote"] = .bool(true) }
        if let subject { record["subject"] = .string(subject) }
        if let group { record["group"] = .string(group.rawValue) }
        if minor { record["minor"] = .bool(true) }
        if !risks.isEmpty { record["risks"] = .array(risks.map { .string($0.rawValue) }) }
        return .object(record)
    }

    public init(from decoder: Decoder) throws {
        guard let label = ToolStepLabel(wire: try JSONValue(from: decoder)) else {
            throw DecodingError.dataCorrupted(
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "A step label has a verb"))
        }
        self = label
    }

    public func encode(to encoder: Encoder) throws { try wire.encode(to: encoder) }

    public var text: String { text(running: false) }

    /// The step's line: "正在运行 …" / "Running …" while running, "运行 …" / "Run …" once finished. What it risks is said
    /// beside it (`riskWords`).
    public func text(running: Bool, names: StepNames = StepNames(), upTo length: Int = 60) -> String {
        if verb == .mcp { return integrationText(running: running, upTo: length) }
        let shown = shownTarget(names, upTo: length)
        if let place, !place.isEmpty, !shown.isEmpty {
            let places = place.replacingOccurrences(of: "、", with: L10n.t("tool.listSeparator"))
            // The target is put in last: the space before it stays also where it is Chinese, as in `text(verb:target:)`.
            let slot = "\u{FFFC}"
            let words: String? =
                switch verb {
                case .search: L10n.t(running ? "tool.searchIn.running" : "tool.searchIn.done", places, slot)
                case .run: L10n.t(running ? "tool.runIn.running" : "tool.runIn.done", places, slot)
                default: nil
                }
            if let words { return words.replacingOccurrences(of: slot, with: shown) }
        }
        return Self.text(verb: verb, target: shown, running: running)
    }

    /// A call to an integration, as what was done with it: "用 Exa 搜索「…」". The name of its tool says nothing to a person
    /// who did not write it, so it stands only where no other word says what was done ("调用 Slack：send message").
    private func integrationText(running: Bool, upTo length: Int) -> String {
        // The server sends them as one (`mcpTitle`, src/shared/gooko-steps.ts).
        let parts = (subject ?? "").components(separatedBy: " \u{00B7} ")
        let server = parts[0]
        let name = Self.cut(target ?? "", length)
        let quoted = name.isEmpty ? "" : L10n.t("tool.quoteFormat", name)
        switch activity {
        case .search where quoted.isEmpty:
            return L10n.t(running ? "tool.service.searching" : "tool.service.searched", server)
        case .search:
            return L10n.t(running ? "tool.service.searchingFor" : "tool.service.searchedFor", server, quoted)
        case .read where quoted.isEmpty, .web where quoted.isEmpty:
            return L10n.t(running ? "tool.service.reading" : "tool.service.read", server)
        case .read, .web:
            return L10n.t(running ? "tool.service.readingTarget" : "tool.service.readTarget", server, quoted)
        default:
            let called = ToolStepLabel(
                verb: .mcp, target: target, quote: quote,
                subject: parts.count > 1 ? L10n.t("tool.service.tool", server, parts[1]) : server)
            return Self.text(verb: .mcp, target: called.shownTarget(upTo: length), running: running)
        }
    }

    /// What a described command also does (deleting, pushing…), which its description must not hide; "" for none.
    public var riskWords: String { Self.said(risks.map(\.words)) }

    /// What of it is said wherever the step is: what cannot be taken back, or reaches others.
    public var notedRisks: [Risk] { risks.filter { !$0.isRoutine } }

    /// What of it stands on the step's own line. A command without a description is that line (`git push origin main`) and
    /// says it already, unless it is too long to show whole.
    public var lineRisks: [Risk] {
        verb == .say || verb == .startJob || (target?.count ?? 0) > 60 ? notedRisks : []
    }

    /// A statement about the command, whether it is over or not: as verbs alone they read as something to tap.
    static func said(_ risks: [String]) -> String {
        guard !risks.isEmpty else { return "" }
        let said = L10n.t("tool.risk.said", listed(risks))
        return said.prefix(1).uppercased() + said.dropFirst()
    }

    static func listed(_ words: [String]) -> String { words.joined(separator: L10n.t("tool.listSeparator")) }

    /// The step's own target. Reads, listings, searches and scripts list what they acted on joined by "、"
    /// (src/shared/shell-steps.ts): said with the reader's joiner. Names and commands stay as written.
    public var listedTarget: String {
        let raw = target ?? ""
        guard ref == nil, !quote, [.read, .list, .search, .script].contains(verb) else { return raw }
        return raw.replacingOccurrences(of: "、", with: L10n.t("tool.listSeparator"))
    }

    /// What the step acted on: an id as the name the app knows, names quoted, at most 60 characters if not said otherwise.
    public func shownTarget(_ names: StepNames = StepNames(), upTo length: Int = 60) -> String {
        let raw = listedTarget
        let name = Self.cut(ref.flatMap { names.name($0, raw) } ?? raw, length)
        if name.isEmpty { return subject ?? "" }
        if quote {
            let quoted = L10n.t("tool.quoteFormat", name)
            if let subject, !subject.isEmpty {
                return L10n.currentLanguage == .en ? "\(subject) \(quoted)" : "\(subject)\(quoted)"
            }
            return quoted
        }
        return subject.map { "\($0) \(name)" } ?? name
    }

    /// A verb with a plain target, as the merged rows say it ("读取 a.ts、b.ts" / "Read a.ts, b.ts").
    public static func text(verb: Verb, target: String, running: Bool = false) -> String {
        if verb == .say { return target }
        let template = words(verb, running: running)
        let text = template.contains("%@") ? String(format: template, locale: L10n.currentLocale, target) : template
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.hasSuffix("：") || trimmed.hasSuffix(":") {
            return String(trimmed.dropLast())
        }
        return trimmed
    }

    /// A verb's words, running or done, from Localizable.strings (tool.verb.<verb>.running|done; %@ is the target).
    static func words(_ verb: Verb, running isRunning: Bool) -> String {
        L10n.t("tool.verb.\(verb.rawValue).\(isRunning ? "running" : "done")")
    }

    /// The raw input behind a row: the command for a shell call, the script for codemode, otherwise the arguments.
    public static func rawInput(_ args: JSONValue?) -> String {
        if let text = args?.stringValue { return text }
        if let command = field(args?.objectValue, ["command", "cmd"]) { return command }
        guard let args, let data = try? encoder.encode(args), let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text == "{}" ? "" : text
    }

    /// What a call was given to work on, for counting it among others.
    public static func given(_ args: JSONValue?) -> ToolStepGiven {
        if args?.stringValue != nil { return .command }
        let record = args?.objectValue
        if field(record, ["command", "cmd"]) != nil { return .command }
        guard let path = field(record, ["path", "file_path", "filePath", "file"]) else { return .other }
        return .file(ToolStepFile(path, machine: field(record, ["machine"])))
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return encoder
    }()

    private static func cut(_ text: String, _ max: Int) -> String {
        text.count > max ? "\(text.prefix(max - 1))…" : text
    }

    private static func field(_ record: [String: JSONValue]?, _ keys: [String]) -> String? {
        guard let record else { return nil }
        for key in keys {
            if let value = record[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
                return value
            }
        }
        return nil
    }
}

/// What a call was given to work on. A label words it, and cuts a path to its last two names.
public enum ToolStepGiven: Sendable, Equatable {
    case command
    case file(ToolStepFile)
    case other
}

/// A file by the path a call was given, on the computer it named (nil: the one Gooko runs on).
public struct ToolStepFile: Sendable, Hashable {
    public let machine: String?
    /// Where the path starts: "/", "~", ".." or "" for the folder the call ran in.
    public let start: String
    private let parts: [String]

    public var name: String { parts.last ?? "" }

    /// Written another way (`./a.ts`, `src/../a.ts`) it is the same file.
    public init(_ path: String, machine: String? = nil) {
        var parts: [String] = []
        for part in path.split(separator: "/").map(String.init) where part != "." {
            if part == "..", let last = parts.last, last != "..", last != "~" {
                parts.removeLast()
            } else if part != ".." || !path.hasPrefix("/") {
                parts.append(part)
            }
        }
        self.machine = machine
        self.parts = parts
        start = path.hasPrefix("/") ? "/" : parts.first.flatMap { ["~", ".."].contains($0) ? $0 : nil } ?? ""
    }
}
