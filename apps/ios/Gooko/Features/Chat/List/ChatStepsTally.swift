import UIKit

/// What stands after the words of a line of steps and is never cut, each apart from the one before it.
struct ChatStepRest: Equatable {
    /// How many steps the words stand for.
    var count = ""
    /// What they delete, push or publish: as dark as text, the words before it are not.
    var risks = ""
    var isInterrupted = false

    var parts: [(text: String, gap: CGFloat, style: ChatLabelStyle)] {
        [
            // One phrase with the words ("查看任务 等 2 步").
            (count, 6, .secondaryGray), (risks, 12, .secondary),
            (isInterrupted ? L10n.t("process.stepInterrupted") : "", 12, .secondaryGray),
        ].filter { !$0.0.isEmpty }
    }
}

/// Several finished calls as one line: how many of each kind there were, then what among them deletes, pushes or
/// publishes, then that one was broken off ("改了 2 个文件，运行 3 条命令   含推送代码"). It says only what is certain: a file
/// changed three times is one file, and a call that fits no kind is one of the others.
struct ChatStepsTally {
    /// In the order they are said, whatever came first: what was changed, what was run, what was looked at. The front of
    /// the line is what stays when there is no room for all of it.
    enum Kind: CaseIterable {
        case edit, command, browser, computer, integration, read, search
    }

    /// More kinds than this are among the others, however wide the screen.
    static let maxKinds = 3

    let tools: [ChatToolRow]
    /// The kinds there were, in the words for each, and how many calls each of them stands for.
    private let said: [(words: String, calls: Int)]

    init(_ tools: [ChatToolRow]) {
        self.tools = tools
        var calls: [Kind: [ChatToolRow]] = [:]
        for tool in tools { if let kind = Kind(tool) { calls[kind, default: []].append(tool) } }
        said = Kind.allCases.compactMap { kind in calls[kind].flatMap { Self.count(kind, $0) } }
    }

    /// The line in the room there is: what does not fit joins the other steps, the last kind first, so that no number is
    /// ever cut. `rest` is what `words` gives way to.
    func line(fits: (_ words: String, _ rest: ChatStepRest) -> Bool) -> (words: String, rest: ChatStepRest) {
        // Nothing but others would say nothing: the first by its words, and how many they are.
        if said.isEmpty, let first = tools.first {
            let words = first.words.isEmpty ? first.name : first.words
            // Its own words say what it deletes.
            let rest = rest(L10n.plural("process.ofSteps", count: tools.count), risks: risks(but: first.deletes))
            // Cut to less than this they say nothing.
            let least = first.deletes.isEmpty ? String(words.prefix(4)) : first.verbWords
            if fits("\(least)…", rest) { return (words, rest) }
        }
        let risks = risks()
        let rest = rest(risks: risks)
        for kept in stride(from: min(said.count, Self.maxKinds), through: 0, by: -1) {
            let words = words(kept)
            if fits(words, rest) { return (words, rest) }
        }
        return (risks.isEmpty ? words(0) : risks, self.rest())
    }

    /// What must not go unsaid, once each, in the order it happened.
    private func risks(but named: [String] = []) -> String {
        var risks: [String] = []
        for risk in tools.flatMap(\.allRisks) where !risks.contains(risk) && !named.contains(risk) {
            risks.append(risk)
        }
        return ToolStepLabel.said(risks)
    }

    private func rest(_ count: String = "", risks: String = "") -> ChatStepRest {
        ChatStepRest(count: count, risks: risks, isInterrupted: tools.contains(where: \.isInterrupted))
    }

    /// The first `kept` kinds and how many other steps there were; of none, how many steps in all.
    private func words(_ kept: Int) -> String {
        guard kept > 0 else { return L10n.plural("process.steps", count: tools.count) }
        let others = tools.count - said.prefix(kept).reduce(0) { $0 + $1.calls }
        let parts =
            said.prefix(kept).map(\.words) + (others > 0 ? [L10n.plural("process.did.other", count: others)] : [])
        let words = parts.joined(separator: L10n.t("tool.pairSeparator"))
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// The words for the calls of one kind. Files are counted by their paths and only where the call went through; one
    /// that did not is another step, unless the same file did later.
    private static func count(_ kind: Kind, _ tools: [ChatToolRow]) -> (words: String, calls: Int)? {
        guard kind == .edit || kind == .read else {
            return (kind.words(tools.count), tools.count)
        }
        let worked = tools.filter { !$0.isError && !$0.isInterrupted }
        let files = Set(worked.compactMap(\.file))
        guard !files.isEmpty else { return nil }
        guard areDistinct(files) else {
            return (kind.words(times: worked.count), worked.count)
        }
        return (
            kind.words(files.count),
            tools.count { tool in tool.file.map(files.contains) == true }
        )
    }

    /// Whether these are as many files as there are paths. `/app/src/a.ts` and `src/a.ts` may be one: where the
    /// second begins is not known here.
    private static func areDistinct(_ files: Set<ToolStepFile>) -> Bool {
        Dictionary(grouping: files) { [$0.machine ?? "", $0.name] }.values
            .allSatisfy { Set($0.map(\.start)).count == 1 }
    }
}

extension ChatStepsTally.Kind {
    fileprivate func words(_ count: Int) -> String {
        switch self {
        case .edit: L10n.plural("process.did.edit", count: count)
        case .command: L10n.plural("process.did.command", count: count)
        case .browser: L10n.plural("process.did.browser", count: count)
        case .computer: L10n.plural("process.did.computer", count: count)
        case .integration: L10n.plural("process.did.integration", count: count)
        case .read: L10n.plural("process.did.read", count: count)
        case .search: L10n.plural("process.did.search", count: count)
        }
    }

    /// Of files, how many there were is not known: how often instead.
    fileprivate func words(times: Int) -> String {
        self == .edit
            ? L10n.plural("process.did.editTimes", count: times) : L10n.plural("process.did.readTimes", count: times)
    }

    /// Nil for the few calls of all sorts that have no kind of their own: tasks, reminders, settings.
    init?(_ tool: ChatToolRow) {
        guard let detail = tool.detail else { return nil }
        let isCommand = if case .command = detail.given { true } else { false }
        switch detail.label.verb {
        // A command is one whatever it is worded as: by its description, or as the file it reads. Other calls are given
        // one without running it, such as the settings of an integration.
        case .say, .read, .search, .list, .edit, .write, .startJob:
            if isCommand {
                self = .command
                return
            }
        default: break
        }
        switch detail.label.verb {
        case .run, .script: self = .command
        // Without a path it is no file: a note, or an edit the server could not name.
        case .edit, .write:
            guard tool.file != nil else { return nil }
            self = .edit
        case .read:
            guard tool.file != nil else { return nil }
            self = .read
        case .search, .list: self = .search
        case .browser: self = .browser
        case .computer: self = .computer
        case .mcp: self = detail.label.activity == .search ? .search : .integration
        default: return nil
        }
    }
}

extension ChatToolRow {
    /// The file it was given, when it was given one.
    fileprivate var file: ToolStepFile? {
        if case .file(let file) = detail?.given { file } else { nil }
    }

    /// What it does that a count must not hide: the risks of its command, or that it deletes something of the person's.
    fileprivate var allRisks: [String] {
        deletes + (detail?.label.notedRisks.map(\.words) ?? [])
    }

    /// What of the person's it deletes, which its own words say too.
    fileprivate var deletes: [String] {
        switch detail?.label.verb {
        case .deleteRoutine?: [L10n.t("tool.risk.deleteRoutine")]
        case .deleteSkill?: [L10n.t("tool.risk.deleteSkill")]
        case .deleteReminder?: [L10n.t("tool.risk.deleteReminder")]
        case .deleteEvent?: [L10n.t("tool.risk.deleteEvent")]
        default: []
        }
    }

    /// Its words without what they are about.
    fileprivate var verbWords: String {
        detail.map { ToolStepLabel.text(verb: $0.label.verb, target: "") } ?? words
    }
}
