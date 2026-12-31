import Foundation

public struct NestedToolCall: Sendable, Equatable {
    public enum Status: String, Sendable, Equatable {
        case ok
        case error
        case unfinished
    }

    public let name: String
    public let summary: String?
    public let status: Status
    public let durationMs: Int?
    public let error: String?

    public var isError: Bool { status == .error }

    public init(
        name: String, summary: String? = nil, status: Status = .ok, durationMs: Int? = nil, error: String? = nil
    ) {
        self.name = name
        self.summary = summary
        self.status = status
        self.durationMs = durationMs
        self.error = error
    }

    public init(name: String, summary: String? = nil, isError: Bool, durationMs: Int? = nil, error: String? = nil) {
        self.init(name: name, summary: summary, status: isError ? .error : .ok, durationMs: durationMs, error: error)
    }

    public init(from projected: ProjectedNestedCall) {
        let summary: String? =
            if let s = projected.summary, !s.isEmpty {
                s
            } else if let bytes = projected.argumentsBytes {
                "(\(bytes) B)"
            } else {
                nil
            }
        let status: Status =
            switch projected.status {
            case "error": .error
            case "unfinished": .unfinished
            default: .ok
            }
        self.init(
            name: projected.name,
            summary: summary,
            status: status,
            durationMs: projected.durationMs,
            error: projected.error
        )
    }
}

public struct ToolStepDetail: Sendable, Equatable {
    public let label: ToolStepLabel
    public let input: String
    public let given: ToolStepGiven
    public let tail: String?
    /// Completed tool duration in milliseconds when timestamps are available.
    public let durationMs: Int?
    /// The thinking block that led to this tool call (folded into its row, matching Desktop `foldThoughts`).
    public let thought: String?
    /// How long the thoughts right before this call took (`assistant.thinkingMs`): said with `thought` once it is folded here.
    public let thoughtMs: Int?
    /// What the call changed for good (`tool_result.receipt`): a turn shows its receipts under it.
    public let receipt: ToolReceipt?
    /// True when a stored toolCall has no matching toolResult (cut off by restart/crash).
    public let unanswered: Bool
    /// True when the tool itself was aborted (e.g., cancelled parallel subagent).
    public let interrupted: Bool
    /// Calls made inside this tool (codemode `nestedCalls` or subagent `details.toolCalls`).
    public let nestedCalls: [NestedToolCall]
    /// False when the host truncated a codemode call trace (`nestedCalls.complete == false`).
    public let nestedCallsComplete: Bool

    public init(
        label: ToolStepLabel,
        input: String,
        given: ToolStepGiven = .other,
        tail: String? = nil,
        durationMs: Int? = nil,
        thought: String? = nil,
        thoughtMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        unanswered: Bool = false,
        interrupted: Bool = false,
        nestedCalls: [NestedToolCall] = [],
        nestedCallsComplete: Bool = true
    ) {
        self.label = label
        self.input = input
        self.given = given
        self.tail = tail
        self.durationMs = durationMs
        self.thought = thought
        self.thoughtMs = thoughtMs
        self.receipt = receipt
        self.unanswered = unanswered
        self.interrupted = interrupted
        self.nestedCalls = nestedCalls
        self.nestedCallsComplete = nestedCallsComplete
    }

    public func withThought(_ thought: String) -> ToolStepDetail {
        ToolStepDetail(
            label: label,
            input: input,
            given: given,
            tail: tail,
            durationMs: durationMs,
            thought: thought,
            thoughtMs: thoughtMs,
            receipt: receipt,
            unanswered: unanswered,
            interrupted: interrupted,
            nestedCalls: nestedCalls,
            nestedCallsComplete: nestedCallsComplete
        )
    }
}

/// How the steps and thoughts of a turn are read, mirroring Desktop `turnFolding.ts`.
public enum ProcessLive {
    /// Joins back-to-back thoughts and folds each finished thought into the tool call it led to (`detail.thought`),
    /// so the timeline reads as actions ("Read → Edit → Run") instead of "thought, step, thought, step".
    /// Matches Desktop `foldThoughts` (`apps/desktop/src/turnFolding.ts`).
    public static func foldThoughts(_ steps: [ProcessStep]) -> [ProcessStep] {
        var joined: [ProcessStep] = []
        for step in steps {
            if case .thinking(let id, let text) = step,
                case .thinking(_, let prevText) = joined.last
            {
                let merged = [
                    prevText.trimmingCharacters(in: .whitespacesAndNewlines),
                    text.trimmingCharacters(in: .whitespacesAndNewlines),
                ]
                .filter { !$0.isEmpty }
                .joined(separator: "\n\n")
                joined[joined.count - 1] = .thinking(id: id, text: merged)
            } else {
                joined.append(step)
            }
        }
        var out: [ProcessStep] = []
        var idx = 0
        while idx < joined.count {
            let current = joined[idx]
            if idx + 1 < joined.count,
                case .thinking(_, let thoughtText) = current,
                case .tool(let id, let name, let summary, let isError, let output, let isRunning, let detail) = joined[
                    idx + 1]
            {
                let trimmed = thoughtText.trimmingCharacters(in: .whitespacesAndNewlines)
                let baseDetail =
                    detail ?? ToolStepDetail(label: .unlabeled(name), input: "")
                let mergedDetail = trimmed.isEmpty ? baseDetail : baseDetail.withThought(trimmed)
                out.append(
                    .tool(
                        id: id, name: name, summary: summary, isError: isError, output: output, isRunning: isRunning,
                        detail: mergedDetail))
                idx += 2
                continue
            }
            out.append(current)
            idx += 1
        }
        return out
    }

    /// The heading of a thought folded onto its call: "Thought for 5s" once it took a second (Desktop `thoughtLabel`).
    public static func thoughtTitle(_ ms: Int?) -> String {
        guard let ms, ms >= 1000 else { return L10n.t("process.thought") }
        return L10n.t("process.thoughtFor", MessageParser.formatTurnDuration(ms))
    }

    /// How long one step took (`1.4s` under 60s, else `1m 12s` / `1 分 12 秒`); nothing under a second, which says
    /// nothing about a step. Matches Desktop `formatStepDuration`.
    public static func formatStepDuration(_ ms: Int) -> String? {
        guard ms >= 1000 else { return nil }
        if ms < 60_000 {
            return String(format: "%.1fs", Double(ms) / 1000.0)
        }
        return MessageParser.formatTurnDuration(ms)
    }

    private static let thoughtHeadingRegex = try? NSRegularExpression(
        pattern: #"^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)"#)
    private static let thoughtLinkRegex = try? NSRegularExpression(pattern: #"!?\[([^\]]*)\]\([^)]*\)"#)
    private static let thoughtPrefixRegex = try? NSRegularExpression(
        pattern: #"(?m)^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+"#)
    private static let thoughtMarkupRegex = try? NSRegularExpression(pattern: #"`+|\*\*|~~"#)
    private static let thoughtWhitespaceRegex = try? NSRegularExpression(pattern: #"\s+"#)
    private static let thoughtSentenceEndRegex = try? NSRegularExpression(
        pattern: #"[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?"#)

    /// One line for a thought: its heading when it opens with one (`**Checking the layout**`), else its first sentence,
    /// without Markdown. When `whole` is true (streaming thought), returns empty until the heading or first sentence
    /// completes so half-typed words never flash. Matches Desktop `thoughtLine`.
    public static func thoughtLine(_ text: String, max: Int = 80, whole: Bool = false) -> String {
        func replace(_ regex: NSRegularExpression?, _ template: String, in string: String) -> String {
            guard let regex else { return string }
            return regex.stringByReplacingMatches(
                in: string, range: NSRange(string.startIndex..., in: string), withTemplate: template)
        }
        let wholeRange = NSRange(text.startIndex..., in: text)
        let heading = thoughtHeadingRegex?
            .firstMatch(in: text, range: wholeRange)
            .flatMap { Range($0.range(at: 1), in: text) }
            .map { String(text[$0]) }
        var plain = replace(thoughtLinkRegex, "$1", in: heading ?? text)
        plain = replace(thoughtPrefixRegex, "", in: plain)
        plain = replace(thoughtMarkupRegex, "", in: plain)
        plain = replace(thoughtWhitespaceRegex, " ", in: plain).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !plain.isEmpty else { return "" }
        // CJK sentences end in full-width marks with no space after them.
        let end: Range<String.Index>? =
            heading == nil
            ? thoughtSentenceEndRegex?.firstMatch(in: plain, range: NSRange(plain.startIndex..., in: plain)).flatMap {
                Range($0.range, in: plain)
            }
            : nil
        if whole, heading == nil, end == nil, plain.count < max {
            return ""
        }
        if let end {
            plain = String(plain[..<end.upperBound])
        }
        return plain.count > max ? String(plain.prefix(max - 1)) + "…" : plain
    }
}
