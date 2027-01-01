import Foundation

/// What a line of a turn's steps says.
struct ChatStepLine: Equatable {
    var words: String
    /// How many steps the words stand for.
    var count = ""
    /// What they delete, push or publish: as dark as text, the words before it are not.
    var risks = ""
    /// That others run at the same time, or that it has to wait.
    var facts: [String] = []

    init(words: String, count: String = "", risks: String = "", facts: [String] = []) {
        self.words = words
        self.count = count
        self.risks = risks
        self.facts = facts
    }

    /// What stands after the words and is never cut, each apart from the one before it.
    var parts: [(text: String, gap: CGFloat, style: ChatLabelStyle)] {
        // One phrase with the words ("查看任务 等 2 步").
        ([(count, 6, .secondaryGray), (risks, 12, .secondary)] + facts.map { ($0, 12, .secondaryGray) })
            .filter { !$0.0.isEmpty }
    }

    fileprivate static let separator = "\u{1F}"
    var key: String { ([words, count, risks] + facts).joined(separator: Self.separator) }
}

/// The words for steps (docs/design-system-ios.md §1): one by its name, several as how many of each kind there were ("改了
/// 2 个文件，运行 3 条命令"), then what among them deletes, pushes or publishes. Which kind a step is, and which file it is of,
/// the server says (`StepCount`). It says only what is certain: a file changed three times is one file, and one whose
/// change failed is none. test/fixtures/steps-line.json has the cases every app words alike.
struct ChatStepWords {
    /// The line is no list: what else there was, it opens on.
    static let maxKinds = 2

    let names: StepNames

    /// A step by its name. Where it stands says that it goes on; only English has no other word for one that does.
    func name(_ label: ToolStepLabel, isRunning: Bool) -> String {
        label.text(running: isRunning && L10n.currentLanguage == .en, names: names, upTo: .max)
    }

    /// `others`: how many more run at the same time.
    func of(_ step: ProcessStep, others: Int = 0) -> ChatStepLine {
        switch step {
        case .thinking(_, _, let ms): return ChatStepLine(words: ProcessLive.thoughtTitle(ms))
        case .organized: return ChatStepLine(words: L10n.t("chat.row.compacted"))
        case .tool:
            guard let tool = ChatToolRow(step, names: names) else { return ChatStepLine(words: "") }
            return ChatStepLine(
                words: tool.words, risks: tool.risks,
                facts: [
                    others > 0 ? L10n.plural("process.othersRunning", count: others) : "",
                    tool.detail?.waitsForRoom == true ? L10n.t("process.waitsForRoom") : "",
                ].filter { !$0.isEmpty })
        }
    }

    /// The line for `steps`. Where it does not fit, the second kind goes: no number is ever cut.
    func of(_ steps: [ProcessStep], fits: (ChatStepLine) -> Bool = { _ in true }) -> ChatStepLine? {
        guard let only = steps.first else { return nil }
        // Without the words of each: a turn at work is worded anew with every letter it writes.
        let tools = steps.compactMap(Call.init)
        guard steps.count > 1, let first = steps.first(where: \.isTool) else { return of(only) }
        let said = StepCount.Kind.allCases.compactMap { kind -> String? in
            let count = Self.count(kind, tools)
            return count > 0 ? Self.words(kind, count) : nil
        }
        guard !said.isEmpty else {
            // Nothing to count: the first by its name, which says itself what it deletes, and how many they are.
            return ChatStepLine(
                words: ChatToolRow(first, names: names)?.words ?? "",
                count: tools.count > 1 ? L10n.plural("process.ofSteps", count: tools.count) : "",
                risks: Self.risks(tools, but: tools[0].deletes))
        }
        let risks = Self.risks(tools)
        func line(_ kinds: Int) -> ChatStepLine {
            let words = said.prefix(kinds).joined(separator: L10n.t("tool.pairSeparator"))
            return ChatStepLine(words: words.prefix(1).uppercased() + words.dropFirst(), risks: risks)
        }
        let whole = line(Self.maxKinds)
        return fits(whole) ? whole : line(1)
    }

    /// What must not go unsaid, once each: what of the person's they delete, then the risks of commands.
    private static func risks(_ tools: [Call], but named: [String] = []) -> String {
        var risks: [String] = []
        for risk in tools.flatMap(\.deletes) + tools.flatMap({ $0.detail?.label.notedRisks.map(\.words) ?? [] })
        where !risks.contains(risk) && !named.contains(risk) {
            risks.append(risk)
        }
        return ToolStepLabel.said(risks)
    }

    /// How many of a kind. Of files, those the calls went through for.
    private static func count(_ kind: StepCount.Kind, _ tools: [Call]) -> Int {
        let tools = tools.filter { $0.detail?.counts?.kind == kind }
        guard kind == .edit || kind == .read else { return tools.count }
        return Set(
            tools.filter(\.wentThrough).compactMap { $0.detail?.counts?.file }
        ).count
    }

    private static func words(_ kind: StepCount.Kind, _ count: Int) -> String {
        switch kind {
        case .edit: L10n.plural("process.did.edit", count: count)
        case .command: L10n.plural("process.did.command", count: count)
        case .browser: L10n.plural("process.did.browser", count: count)
        case .computer: L10n.plural("process.did.computer", count: count)
        case .integration: L10n.plural("process.did.integration", count: count)
        case .read: L10n.plural("process.did.read", count: count)
        case .search: L10n.plural("process.did.search", count: count)
        }
    }
}

/// What of a call is counted.
private struct Call {
    let detail: ToolStepDetail?
    let wentThrough: Bool

    init?(_ step: ProcessStep) {
        guard case .tool(_, _, _, let isError, _, let isRunning, let detail) = step else { return nil }
        self.detail = detail
        wentThrough = !isError && !isRunning && detail?.interrupted != true
    }

    /// What of the person's it deletes, which its own words say too.
    var deletes: [String] {
        switch detail?.label.verb {
        case .deleteRoutine?: [L10n.t("tool.risk.deleteRoutine")]
        case .deleteSkill?: [L10n.t("tool.risk.deleteSkill")]
        case .deleteReminder?: [L10n.t("tool.risk.deleteReminder")]
        case .deleteEvent?: [L10n.t("tool.risk.deleteEvent")]
        default: []
        }
    }
}

/// A call as its line and its sheet show it.
struct ChatToolRow: Equatable {
    let id: String
    let name: String
    let words: String
    /// What it deletes, pushes or publishes that its words do not say. What it ends is only in its details.
    var risks = ""
    let isError: Bool
    let output: String?
    let isRunning: Bool
    let detail: ToolStepDetail?
    /// The pictures it returned, for its details: never outside them.
    var images: [AssistantToolImage] = []

    init?(_ step: ProcessStep, names: StepNames = StepNames(), images: [AssistantToolImage] = []) {
        guard case .tool(let id, let name, let summary, let isError, let output, let isRunning, let detail) = step
        else { return nil }
        self.id = id
        self.name = name
        // Worded here, not when the step was parsed: the names of the ids it was given may arrive later. Whole: what shows
        // it cuts it to the room it has, and the step's details have room for all of it.
        let words = detail.map { ChatStepWords(names: names).name($0.label, isRunning: isRunning) } ?? summary
        self.words = words.isEmpty ? name : words
        risks = ToolStepLabel.said(detail?.label.lineRisks.map(\.words) ?? [])
        self.isError = isError
        self.output = output
        self.isRunning = isRunning
        self.detail = detail
        self.images = images.filter { $0.callId == id }
    }
}
