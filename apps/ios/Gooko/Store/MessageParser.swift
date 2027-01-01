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
        asks: TurnAsks = TurnAsks(),
        facts: TurnFacts = TurnFacts()
    )

    public var id: String {
        switch self {
        case .notice(let id, _, _, _, _, _): id
        case .trigger(let id, _): id
        case .runResultCards(let id, _, _, _, _): id
        case .compaction(let id, _, _): id
        case .routineResult(let id, _, _): id
        case .user(let id, _, _, _, _, _, _, _): id
        case .assistant(let id, _, _, _, _, _, _, _, _, _): id
        }
    }

    public var timestampMs: Double? {
        switch self {
        case .user(_, _, _, _, _, let ts, _, _), .assistant(_, _, _, _, _, _, _, let ts, _, _): ts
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
        case .assistant(_, let segments, _, _, let files, _, _, _, _, _):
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
    public let ended: ToolEnd?
    /// As on a message (`ProjectedAssistantEntry.reply`).
    public let reply: TurnReply?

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
        ended: ToolEnd? = nil,
        reply: TurnReply? = nil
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
        self.ended = ended
        self.reply = reply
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
                ended: tr.ended,
                reply: tr.reply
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
        precomputedToolResults: [String: ToolResultSummary]? = nil,
        live: LiveTurn? = nil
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
        var named: Set<String> = []

        func flushAssistantGroup() {
            guard !pendingAssistantGroup.isEmpty else { return }
            defer {
                pendingAssistantGroup.removeAll(keepingCapacity: true)
                compactions.removeAll()
            }
            let turn = pendingAssistantGroup[0].turn
            if let item = buildAssistantTurn(
                // What comes apart from the rest of its turn has a row of its own.
                id: turn.map { named.insert($0).inserted } == false ? pendingAssistantGroup[0].id : nil,
                from: pendingAssistantGroup, toolResults: toolResults, compactions: compactions,
                steps: live.flatMap { $0.id != nil && $0.id == turn ? $0.steps : nil } ?? [:])
            {
                items.append(item)
            }
        }

        for projected in entries {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .assistant(let a):
                // What woke it for another turn may be nothing that is shown.
                if let last = pendingAssistantGroup.last, last.turn != a.turn { flushAssistantGroup() }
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
}
