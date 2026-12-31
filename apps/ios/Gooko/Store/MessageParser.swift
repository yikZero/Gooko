import Foundation

public struct AssistantToolImage: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let file: FileObject
    /// `"inline"` (resized Pi tool output image) or `"path"` (host path screenshot).
    public let source: String
    public let sourcePath: String?
    /// The tool call that returned it: the picture is shown with that call's step.
    public var callId: String? = nil

    public init(
        id: String,
        name: String,
        file: FileObject,
        source: String = "path",
        sourcePath: String? = nil,
        callId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.file = file
        self.source = source
        self.sourcePath = sourcePath ?? file.sourcePath
        self.callId = callId
    }

    /// Whether what embeds these files shows this picture already: always by `file.id`; an `inline` one (Pi resizes what
    /// `read` returns) also by the file it was read from.
    func isShown(byFiles ids: Set<String>, from paths: Set<String>) -> Bool {
        ids.contains(file.id) || (source == "inline" && sourcePath.map(paths.contains) == true)
    }
}

public enum ProcessStep: Sendable, Equatable, Identifiable {
    case thinking(id: String, text: String)
    case narration(id: String, text: String)
    /// `summary` is the row's words ("读取 a.swift"); `detail` keeps the raw input and, while it runs, its last output line.
    case tool(
        id: String, name: String, summary: String, isError: Bool, output: String?, isRunning: Bool,
        detail: ToolStepDetail? = nil)
    /// The conversation was organized into memory by itself while the turn went on; `summary`: what was carried forward.
    case organized(id: String, summary: String)
    /// What the turn at work is on in place of a step: its memory is being organized, or it tries again.
    case doing(words: String)

    public var id: String {
        switch self {
        case .thinking(let id, _): id
        case .narration(let id, _): id
        case .organized(let id, _): id
        case .doing: "doing"
        case .tool(let id, _, _, _, _, _, _): id
        }
    }
}

public enum TurnSegment: Sendable, Equatable, Identifiable {
    case process(id: String, steps: [ProcessStep])
    case text(id: String, markdown: String)

    public var id: String {
        switch self {
        case .process(let id, _): id
        case .text(let id, _): id
        }
    }
}

/// Whether a turn asked with `ask_user` cards, and what those cards got while the turn waited on them (protocol 14:
/// the call's result carries the answers, no message of the person's does).
public struct TurnAsks: Sendable, Equatable {
    public var asked: Bool
    public var answered: [AnsweredItem]

    public init(asked: Bool = false, answered: [AnsweredItem] = []) {
        self.asked = asked
        self.answered = answered
    }
}

public enum DisplayItem: Sendable, Equatable, Identifiable {
    case notice(id: String, title: String, preview: String, body: String, time: String? = nil, count: Int = 1)
    case trigger(id: String, trigger: SystemTriggerItem)
    /// `closed`: what the cards that do not stand open say as one line.
    case runResultCards(
        id: String, cards: [RunResultCardItem], closed: SystemTriggerItem? = nil, rest: RunResultCardsRest? = nil,
        time: String? = nil)
    case compaction(id: String, summary: String, time: String? = nil)
    /// A routine's report posted into the conversation (`gooko-routine-result`): its name and time, then the report.
    case routineResult(id: String, title: String, body: String)
    /// `said`: the person's own words an assistant (`sender`) handed on with its brief (`ProjectedUserEntry.said`).
    case user(
        id: String, text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
        timestampMs: Double? = nil, quote: MessageQuote? = nil, said: [String]? = nil)
    /// `files`: content-addressed `FileObject` map keyed by `file.id` across the turn.
    case assistant(
        id: String,
        segments: [TurnSegment],
        toolImages: [AssistantToolImage],
        stop: EntryStop? = nil,
        files: [String: FileObject],
        durationMs: Int? = nil,
        /// What the turn says the owner has to do next (its `wrap_up`, or an older reply's hidden line; projected on the server).
        todo: String? = nil,
        timestampMs: Double? = nil,
        /// The turn's valid, non-failed `ask_user` calls (anchor merged decision receipts), and what they got while it
        /// waited on them.
        asks: TurnAsks = TurnAsks()
    )

    public var id: String {
        switch self {
        case .notice(let id, _, _, _, _, _): id
        case .trigger(let id, _): id
        case .runResultCards(let id, _, _, _, _): id
        case .compaction(let id, _, _): id
        case .routineResult(let id, _, _): id
        case .user(let id, _, _, _, _, _, _, _): id
        case .assistant(let id, _, _, _, _, _, _, _, _): id
        }
    }

    public var timestampMs: Double? {
        switch self {
        case .user(_, _, _, _, _, let ts, _, _), .assistant(_, _, _, _, _, _, _, let ts, _): ts
        case .notice, .trigger, .runResultCards, .compaction, .routineResult: nil
        }
    }

    public var copyableText: String? {
        switch self {
        case .notice(_, _, _, let body, _, _):
            return body
        case .trigger(_, let trigger):
            return trigger.body.isEmpty ? trigger.title : trigger.body
        case .runResultCards(_, let cards, _, let rest, _):
            let parts =
                cards.map { GookoURI.humanize($0.reply, files: $0.files) }.filter { !$0.isEmpty }
                + (rest.map { [$0.body] } ?? [])
            return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
        case .compaction(_, let summary, _):
            return summary.isEmpty ? nil : summary
        case .routineResult(_, _, let body):
            return body
        case .user(_, let text, _, let answers, _, _, _, _):
            if !answers.isEmpty {
                let sep = L10n.currentLanguage == .en ? ": " : "："
                return answers.map { "\($0.header ?? $0.question)\(sep)\($0.answer)" }.joined(separator: "\n")
            }
            return text.isEmpty ? nil : text
        case .assistant(_, let segments, _, _, let files, _, _, _, _):
            let texts = segments.compactMap { seg -> String? in
                if case .text(_, let md) = seg { return GookoURI.humanize(md, files: files) }
                return nil
            }
            return texts.isEmpty ? nil : texts.joined(separator: "\n\n")
        }
    }
}

public struct ToolResultSummary: Sendable, Equatable {
    public let seq: Int
    public let isError: Bool
    public let output: String
    public let durationMs: Int?
    /// How long its turn had taken when it was stored (`tool_result.turnMs`).
    public let turnMs: Int?
    public let receipt: ToolReceipt?
    /// What its `ask_user` card got while the turn waited on it.
    public let answers: [AnsweredItem]
    public let files: [ToolFileItem]
    public let timestampMs: Double?
    public let nestedCalls: [NestedToolCall]
    public let nestedCallsComplete: Bool
    public let isAborted: Bool

    public init(
        seq: Int = 0,
        isError: Bool,
        output: String,
        durationMs: Int? = nil,
        turnMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        answers: [AnsweredItem] = [],
        files: [ToolFileItem] = [],
        timestampMs: Double? = nil,
        nestedCalls: [NestedToolCall] = [],
        nestedCallsComplete: Bool = true,
        isAborted: Bool = false
    ) {
        self.seq = seq
        self.isError = isError
        self.output = output
        self.durationMs = durationMs
        self.turnMs = turnMs
        self.receipt = receipt
        self.answers = answers
        self.files = files
        self.timestampMs = timestampMs
        self.nestedCalls = nestedCalls
        self.nestedCallsComplete = nestedCallsComplete
        self.isAborted = isAborted
    }
}

/// Pure Swift 6 display-item builder consuming server-projected `ProjectedEntry` values.
public enum MessageParser {
    private static func formatClock(fromMs ms: Double?) -> String? {
        ms.map { Date(timeIntervalSince1970: $0 / 1000).clockTime }
    }

    /// Formats a finished turn duration (`15 秒` / `15s`, `5 分 48 秒` / `5m 48s`).
    public static func formatTurnDuration(_ ms: Int) -> String {
        let totalSeconds = max(1, Int((Double(ms) / 1000).rounded()))
        if totalSeconds < 60 { return L10n.t("duration.seconds", totalSeconds) }
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        let seconds = totalSeconds % 60
        if hours > 0 {
            return minutes > 0 ? L10n.t("duration.hoursMinutes", hours, minutes) : L10n.t("duration.hours", hours)
        }
        return seconds > 0 ? L10n.t("duration.minutesSeconds", minutes, seconds) : L10n.t("duration.minutes", minutes)
    }

    /// A block of steps none of which is work of the turn's: only that its memory was organized.
    private static func isAside(_ segment: TurnSegment) -> Bool {
        guard case .process(_, let steps) = segment else { return false }
        return steps.allSatisfy { if case .organized = $0 { true } else { false } }
    }

    /// Folds finished multi-round assistant turns (interleaved narration & multiple tool bursts) into one leading process disclosure.
    /// A turn can be over without an answer: it gave way to its person's next message, or ended on a card for them. The
    /// last thing it said then stays out, as nothing else tells what it was doing (`endsInSteps`). Not one that was
    /// `stopped`: that is said on the bar. That its memory was organized does not make the answer before it one of the
    /// things said on the way, and alone it is nothing to head. Desktop: `foldTurnSegments`.
    public static func foldFinishedSegments(
        _ segments: [TurnSegment], stopped: Bool = false
    ) -> (segments: [TurnSegment], folded: Bool, endsInSteps: Bool) {
        let blocks = segments.filter { if case .process = $0 { true } else { false } }
        guard let lastWork = segments.lastIndex(where: { if case .process = $0 { !isAside($0) } else { false } }),
            case .process(let headId, _) = blocks.first
        else {
            return (segments.filter { if case .process = $0 { false } else { true } }, false, false)
        }
        // One block of steps and the answer to it: they stand as they are.
        if blocks.count == 1, lastWork == 0, segments.count <= 2 { return (segments, false, false) }

        let lastText = segments.lastIndex {
            if case .text(_, let markdown) = $0 { !markdown.allSatisfy(\.isWhitespace) } else { false }
        }
        let answered = lastText.map { $0 > lastWork } ?? false
        let words = answered || !stopped ? lastText : nil
        let timeline = segments.indices.filter { $0 != words }.flatMap { steps(of: segments[$0]) }
        guard !timeline.isEmpty else { return (segments, false, false) }
        return (
            [.process(id: headId, steps: timeline)] + (words.map { [segments[$0]] } ?? []), true,
            words != nil && !answered
        )
    }

    /// A segment as steps under a head: what was said is one of them.
    private static func steps(of segment: TurnSegment) -> [ProcessStep] {
        switch segment {
        case .process(_, let steps): return steps
        case .text(let id, let markdown):
            let trimmed = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? [] : [.narration(id: id, text: trimmed)]
        }
    }

    /// Up to where a turn at work has folded into its head: all but the latest thing said and the steps since. By place
    /// among the turn's segments, which the stored message keeps from the draft it was.
    public struct LiveFold: Sendable, Equatable {
        /// The thing said that stands under the head.
        let shown: Int
        /// The steps up to here are under the head, also those that came after `shown`.
        let stepsUpTo: Int

        /// A new thing said takes the place of the one before it only once it is whole: a step follows it, or it is no
        /// longer being written (`writes`: the turn's last words are). The steps between the two go as its first words
        /// come, in their room. Desktop: `foldedWhileLive`.
        static func due(_ segments: [TurnSegment], writes: Bool) -> LiveFold? {
            let said = segments.indices.filter { if case .text = segments[$0] { true } else { false } }
            guard let last = said.last else { return nil }
            let isWriting = writes && last == segments.count - 1
            return LiveFold(shown: isWriting ? said.dropLast().last ?? last : last, stepsUpTo: last)
        }

        func folds(_ index: Int, _ segment: TurnSegment) -> Bool {
            if case .process = segment { return index < stepsUpTo }
            return index < shown
        }
    }

    /// A turn at work: its head first, holding what `fold` says, then the rest where it came. `stored` and `draft` are
    /// two rows; the head is in the first there is (`inDraft`). None for words alone, which show by themselves that it
    /// works, but for one that `needsHead`. The steps before anything was said are the head's own.
    /// `doing`: what it is on in place of a step. Desktop: `AssistantTurnItem`.
    public static func liveView(
        stored: [TurnSegment], draft: [TurnSegment], fold: LiveFold?, inDraft: Bool = false, needsHead: Bool = false,
        doing: String? = nil
    ) -> (stored: [TurnSegment], draft: [TurnSegment], hasHead: Bool) {
        let all = stored + draft
        var under: [ProcessStep] = []
        var rest: (stored: [TurnSegment], draft: [TurnSegment]) = ([], [])
        var headId: String?
        for (index, segment) in all.enumerated() {
            if headId == nil, case .process(let id, _) = segment { headId = id }
            let isFolded = fold?.folds(index, segment) == true
            if isFolded || (index == 0 && headId != nil) {
                under += steps(of: segment)
            } else if index < stored.count {
                rest.stored.append(segment)
            } else {
                rest.draft.append(segment)
            }
        }
        if let doing {
            let step = ProcessStep.doing(words: doing)
            func add(to part: inout [TurnSegment]) {
                if case .process(let id, let steps) = part.last {
                    part[part.count - 1] = .process(id: id, steps: steps + [step])
                } else {
                    part.append(.process(id: "doing", steps: [step]))
                }
            }
            if rest.stored.isEmpty, rest.draft.isEmpty {
                under.append(step)
            } else if rest.draft.isEmpty, !inDraft {
                add(to: &rest.stored)
            } else {
                add(to: &rest.draft)
            }
        }
        guard headId != nil || needsHead || doing != nil else { return (stored, draft, false) }
        let head = TurnSegment.process(id: headId ?? "head", steps: under)
        return inDraft ? ([], [head] + rest.draft, true) : ([head] + rest.stored, rest.draft, true)
    }

    public static func extractToolResult(from projected: ProjectedEntry) -> (
        callId: String, summary: ToolResultSummary
    )? {
        guard case .toolResult(let tr) = projected else { return nil }
        let nestedCalls = tr.nestedCalls?.calls.map(NestedToolCall.init(from:)) ?? []
        let complete = tr.nestedCalls?.complete ?? true
        return (
            tr.callId,
            ToolResultSummary(
                seq: tr.seq,
                isError: tr.isError,
                output: tr.output ?? "",
                durationMs: tr.durationMs,
                turnMs: tr.turnMs,
                receipt: tr.receipt,
                answers: tr.answers ?? [],
                files: tr.files ?? [],
                timestampMs: tr.timestamp,
                nestedCalls: nestedCalls,
                nestedCallsComplete: complete,
                isAborted: tr.aborted == true
            )
        )
    }

    public static func buildSingleNonAssistantItem(from projected: ProjectedEntry) -> DisplayItem? {
        switch projected {
        case .hidden, .assistant, .toolResult:
            return nil

        case .compaction(let c):
            return .compaction(
                id: c.id,
                summary: c.summary.trimmingCharacters(in: .whitespacesAndNewlines),
                time: formatClock(fromMs: c.timestamp)
            )

        case .trigger(let t):
            return .trigger(
                id: t.id,
                trigger: SystemTriggerItem(
                    id: t.id, line: t.line, lines: t.lines, jobs: t.details?.jobs ?? [], body: t.body,
                    absorbable: t.absorb))

        case .notice(let n):
            let fallbackTime = formatClock(fromMs: n.timestamp)
            switch n.notice {
            case .routineResult(let name, _, let body):
                let titleName = (name?.isEmpty == false) ? name! : L10n.t("chat.row.routineResult")
                let title = [titleName, fallbackTime].compactMap { $0 }.joined(separator: "  ")
                return .routineResult(id: n.id, title: title, body: body)

            case .extensionError(let extensionPath, let event, let body):
                let source = [extensionPath, event].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " / ")
                return .notice(
                    id: n.id,
                    title: L10n.t("chat.row.extensionError"),
                    preview: body,
                    body: [source, body].filter { !$0.isEmpty }.joined(separator: "\n\n")
                )

            case .dream(let body, let preview):
                let title = preview ?? body
                guard !title.isEmpty else { return nil }
                return .notice(
                    id: n.id,
                    title: title,
                    preview: "",
                    body: title == body ? "" : body,
                    time: fallbackTime,
                    count: 1
                )

            case .notes(let notes):
                if let cards = notes.cards, !cards.isEmpty {
                    let items = cards.map(RunResultCardItem.init(from:))
                    let restItem: RunResultCardsRest? = notes.rest.map { r in
                        let label = TimelinePolicy.noticeHeadline(finding: r.finding, member: r.member, count: r.count)
                        return RunResultCardsRest(label: label, body: r.body)
                    }
                    let closed = items.filter { !$0.isExpanded }
                    // Without a line: from a server that does not say one yet.
                    let line = notes.line ?? .named(closed.map(\.title).joined(separator: ", "))
                    return .runResultCards(
                        id: n.id, cards: items,
                        closed: closed.isEmpty
                            ? nil
                            : SystemTriggerItem(
                                id: n.id, line: line, lines: notes.lines, cards: closed, body: "",
                                absorbable: notes.absorb == true),
                        rest: restItem, time: notes.time ?? fallbackTime)
                }
                let headline = TimelinePolicy.noticeHeadline(
                    finding: notes.finding, member: notes.member, count: notes.count)
                return .notice(
                    id: n.id,
                    title: headline,
                    preview: "",
                    body: notes.body,
                    time: notes.time ?? fallbackTime,
                    count: notes.count
                )
            }

        case .user(let u):
            let files = u.files ?? []
            let answers = u.answers ?? []
            guard !u.text.isEmpty || !files.isEmpty || !answers.isEmpty else {
                return nil
            }
            let sender = u.peer.map {
                QueuedSender(kind: "assistant", id: $0.id, conversationId: $0.conversationId, name: $0.name)
            }
            return .user(
                id: u.id,
                text: u.text,
                files: files,
                answers: answers,
                sender: sender,
                timestampMs: u.timestamp,
                quote: u.quote,
                said: u.said
            )
        }
    }

    public static func buildDisplayItems(
        from entries: [ProjectedEntry],
        precomputedToolResults: [String: ToolResultSummary]? = nil
    ) -> [DisplayItem] {
        let toolResults: [String: ToolResultSummary]
        if let precomputedToolResults {
            toolResults = precomputedToolResults
        } else {
            var extractedMap: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = extractToolResult(from: projected) {
                    extractedMap[extracted.callId] = extracted.summary
                }
            }
            toolResults = extractedMap
        }

        var items: [DisplayItem] = []
        var pendingAssistantGroup: [ProjectedAssistantEntry] = []
        // Those that came by themselves are steps of the turn they came in: the one before them, or before its first
        // reply the next.
        var compactions: [ProjectedCompactionEntry] = []

        func flushAssistantGroup() {
            guard !pendingAssistantGroup.isEmpty else { return }
            defer {
                pendingAssistantGroup.removeAll(keepingCapacity: true)
                compactions.removeAll()
            }
            if let item = buildAssistantTurn(
                from: pendingAssistantGroup, toolResults: toolResults, compactions: compactions)
            {
                items.append(item)
            }
        }

        for projected in entries {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .assistant(let a):
                pendingAssistantGroup.append(a)
            case .compaction(let compaction) where !compaction.asked:
                compactions.append(compaction)
            case .compaction, .notice, .trigger, .user:
                flushAssistantGroup()
                if case .user = projected { compactions.removeAll() }
                if let item = buildSingleNonAssistantItem(from: projected) {
                    items.append(item)
                }
            }
        }

        flushAssistantGroup()
        return items
    }

    /// Hot-path 32ms draft builder: avoids copying/trimming multi-kilobyte text blocks unnecessarily. The parts are
    /// taken in their order, as a stored message's are (`buildAssistantTurn`): thoughts and running tools gather into
    /// steps until text closes them, so a running tool is a step where it started.
    public static func buildDraftSegments(from draft: LiveDraft) -> [TurnSegment] {
        var segments: [TurnSegment] = []
        var pendingSteps: [ProcessStep] = []

        // A block of steps is named by its first thought, which a tool starting or ending does not move; one of tools
        // alone by the text written before it.
        var processStart: String?
        var toolsStart = 0
        func flushProcess() {
            guard !pendingSteps.isEmpty else { return }
            let tools = toolsStart == 0 ? "tools" : "tools-\(toolsStart)"
            segments.append(.process(id: "draft-proc-\(processStart ?? tools)", steps: pendingSteps))
            pendingSteps.removeAll(keepingCapacity: true)
            processStart = nil
        }

        // The place of a thought or text among what the model writes (the message's content index).
        var idx = 0
        for part in draft.parts {
            if let tool = part.tool, let callId = part.callId {
                if pendingSteps.isEmpty { toolsStart = idx }
                pendingSteps.append(
                    .tool(
                        id: "draft-tool-\(callId)",
                        name: tool.name,
                        summary: tool.step.text(running: true),
                        isError: false,
                        output: nil,
                        isRunning: true,
                        detail: ToolStepDetail(
                            label: tool.step,
                            input: ToolStepLabel.rawInput(tool.args), given: ToolStepLabel.given(tool.args),
                            tail: tool.tail)
                    )
                )
                continue
            }
            defer { idx += 1 }
            guard part.text.contains(where: { !$0.isWhitespace }) else { continue }
            if part.type == "thinking" {
                let trimmed = part.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if pendingSteps.isEmpty { toolsStart = idx }
                if processStart == nil { processStart = "\(idx)" }
                pendingSteps.append(.thinking(id: "draft-think-\(idx)", text: trimmed))
            } else {
                flushProcess()
                // As in a stored message: text with no step between is one piece, each part a paragraph.
                if case .text(let previousId, let previous) = segments.last {
                    segments[segments.count - 1] = .text(id: previousId, markdown: previous + "\n\n" + part.text)
                } else {
                    segments.append(.text(id: "draft-text-\(idx)", markdown: part.text))
                }
            }
        }
        flushProcess()
        return segments
    }

    public static func buildAssistantTurn(
        from group: [ProjectedAssistantEntry],
        toolResults: [String: ToolResultSummary],
        compactions: [ProjectedCompactionEntry] = []
    ) -> DisplayItem? {
        guard let first = group.first else { return nil }
        let turnId = first.id.isEmpty ? "turn-\(first.seq)" : first.id
        var segments: [TurnSegment] = []
        var pendingSteps: [ProcessStep] = []
        var rawToolImages: [AssistantToolImage] = []
        var seenFileIds: Set<String> = []
        var stop: EntryStop?
        var todo: String?
        var asks = TurnAsks()
        // The turn waited for an answer since the last text: what it says next is another thing said.
        var hasWaited = false
        var turnFiles: [String: FileObject] = [:]
        var embeddedFileIds = Set<String>()
        var embeddedSourcePaths = Set<String>()
        // How long the turn has taken, as its last message or result says: the server counts it.
        var last: (seq: Int, turnMs: Int?) = (0, nil)
        var latestMs: Double?
        var processStartKey: String?
        // The calls a stop broke off, which the server names: not failures of their own.
        var brokenOff: [String] = []
        if case .aborted(_, let calls?) = group.last?.stop { brokenOff = calls }
        // How long the thoughts at the end of the pending steps took: the call right after them says it with its thought.
        var trailingThoughtMs: Int?

        func recordTimestamp(_ ms: Double?) {
            guard let ms, ms.isFinite, ms > 0 else { return }
            if latestMs == nil || ms > latestMs! { latestMs = ms }
        }

        func flushProcess() {
            trailingThoughtMs = nil
            guard !pendingSteps.isEmpty else { return }
            segments.append(.process(id: "\(turnId)-proc-\(processStartKey ?? "0")", steps: pendingSteps))
            pendingSteps.removeAll(keepingCapacity: true)
            processStartKey = nil
        }

        var organized = compactions[...]
        func organizedBefore(_ seq: Int) {
            while let next = organized.first, next.seq < seq {
                organized.removeFirst()
                if pendingSteps.isEmpty { processStartKey = "\(next.seq)" }
                trailingThoughtMs = nil
                pendingSteps.append(
                    .organized(id: next.id, summary: next.summary.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
        }

        for entry in group {
            organizedBefore(entry.seq)
            recordTimestamp(entry.timestamp)
            if entry.seq > last.seq { last = (entry.seq, entry.turnMs) }
            // The message's thinking time is its first thought's.
            var thinkingMs = entry.thinkingMs
            // Always update from the latest entry in the turn so a clean concluding reply clears any prior stop.
            stop = entry.stop
            // The last message of the turn says whose turn it is: one that follows without a line clears the line before it.
            todo = entry.todo

            for (idx, part) in entry.parts.enumerated() {
                let blockKey = "\(entry.seq)-\(idx)"
                switch part {
                case .thinking(let text):
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        if pendingSteps.isEmpty { processStartKey = blockKey }
                        pendingSteps.append(.thinking(id: "think-\(blockKey)", text: trimmed))
                        if let ms = thinkingMs { trailingThoughtMs = (trailingThoughtMs ?? 0) + ms }
                        thinkingMs = nil
                    }
                case .toolCall(let callId, let name, let args, let stepLabel, let questions):
                    let result = toolResults[callId]
                    if let result, result.seq > last.seq { last = (result.seq, result.turnMs) }
                    // A question that was asked is a card, not a step; an `ask_user` call that failed is a failed step.
                    if name == "ask_user", let questions, !questions.isEmpty, result?.isError != true {
                        asks.asked = true
                        if let result, !result.answers.isEmpty {
                            asks.answered += result.answers
                            hasWaited = true
                        }
                        continue
                    }
                    if pendingSteps.isEmpty { processStartKey = blockKey }
                    recordTimestamp(result?.timestampMs)
                    let thoughtMs = trailingThoughtMs
                    trailingThoughtMs = nil
                    let outputPreview = result?.output.isEmpty == false ? String(result!.output.prefix(2000)) : nil
                    pendingSteps.append(
                        .tool(
                            id: callId,
                            name: name,
                            summary: stepLabel.text,
                            isError: result?.isError ?? false,
                            output: outputPreview,
                            isRunning: false,
                            detail: ToolStepDetail(
                                label: stepLabel,
                                input: ToolStepLabel.rawInput(args),
                                given: ToolStepLabel.given(args),
                                // The server has worked the time out (measured, else from the stored times).
                                durationMs: result?.durationMs,
                                thoughtMs: thoughtMs,
                                receipt: result?.receipt,
                                unanswered: result == nil && entry.expectingTools == true,
                                interrupted: result?.isAborted == true || brokenOff.contains(callId),
                                nestedCalls: result?.nestedCalls ?? [],
                                nestedCallsComplete: result?.nestedCallsComplete ?? true
                            )
                        )
                    )
                    if let result, !result.files.isEmpty {
                        // `read` names the file in its arguments, not its result: the answer that shows that file hides this copy.
                        let readPath = name == "read" ? args["path"]?.stringValue : nil
                        for (fileIdx, item) in result.files.enumerated() {
                            guard item.file.isRenderableInlineImage else { continue }
                            let seenKey = "file:\(item.file.id)"
                            guard !seenFileIds.contains(seenKey) else { continue }
                            seenFileIds.insert(seenKey)
                            rawToolImages.append(
                                AssistantToolImage(
                                    id: "\(callId)-\(item.file.id)-\(fileIdx)",
                                    name: name,
                                    file: item.file,
                                    source: item.source,
                                    sourcePath: item.file.sourcePath ?? readPath,
                                    callId: callId
                                ))
                        }
                    }
                case .text(let text):
                    if text.contains(where: { !$0.isWhitespace }) {
                        flushProcess()
                        // Text with no step or answer between is one piece of the answer, within a message and across
                        // messages: each a paragraph of its own (a single line break would run it into the last one's).
                        if case .text(let previousId, let previous) = segments.last, !hasWaited {
                            segments[segments.count - 1] = .text(id: previousId, markdown: previous + "\n\n" + text)
                        } else {
                            segments.append(.text(id: "text-\(blockKey)", markdown: text))
                        }
                        hasWaited = false
                        if let entryFiles = entry.files {
                            for (fid, obj) in entryFiles { turnFiles[fid] = obj }
                        }
                        if let ids = entry.embeddedFileIds {
                            for fid in ids {
                                embeddedFileIds.insert(fid)
                                if let srcPath = entry.files?[fid]?.sourcePath {
                                    embeddedSourcePaths.insert(srcPath)
                                }
                            }
                        }
                    }
                }
            }
        }

        organizedBefore(.max)
        flushProcess()
        // One that the answer's Markdown embeds is in the answer.
        let toolImages = rawToolImages.filter { !$0.isShown(byFiles: embeddedFileIds, from: embeddedSourcePaths) }
        guard !segments.allSatisfy(isAside) || !toolImages.isEmpty || stop != nil || todo != nil || asks.asked
        else { return nil }
        return .assistant(
            id: turnId,
            segments: segments,
            toolImages: toolImages,
            stop: stop,
            files: turnFiles,
            durationMs: last.turnMs,
            todo: todo,
            timestampMs: latestMs,
            asks: asks
        )
    }

    /// A settled turn that ended on no stop while a stored tool call still waits for its result was cut off (a restart,
    /// a crash). While the turn streams, such a call is running (`ChatRow.liveTurn`), not cut.
    public static func isCut(segments: [TurnSegment], stop: EntryStop?, streaming: Bool) -> Bool {
        guard !streaming, stop == nil else { return false }
        return segments.contains { segment in
            guard case .process(_, let steps) = segment else { return false }
            return steps.contains { step in
                if case .tool(_, _, _, _, _, false, let detail) = step { detail?.unanswered == true } else { false }
            }
        }
    }

}
