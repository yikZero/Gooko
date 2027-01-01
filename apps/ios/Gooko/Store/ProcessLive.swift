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
    /// What was thought before it, since the step before.
    public struct Thought: Sendable, Equatable {
        public let id: String
        public let text: String
        /// As the server worked it out (`assistant.thinkingMs`).
        public let durationMs: Int?

        public init(id: String, text: String, durationMs: Int? = nil) {
            self.id = id
            self.text = text
            self.durationMs = durationMs
        }
    }

    public let label: ToolStepLabel
    public let input: String
    /// Its input is a command.
    public let isCommand: Bool
    /// What it counts as among others, and the file it is of.
    public let counts: StepCount?
    public let tail: String?
    /// It has not started: the computer has no room for it yet.
    public let waitsForRoom: Bool
    /// Completed tool duration in milliseconds when timestamps are available.
    public let durationMs: Int?
    public let thoughts: [Thought]
    /// What the call changed for good (`tool_result.receipt`): a turn shows its receipts under it.
    public let receipt: ToolReceipt?
    /// Broken off by a stop or a restart rather than failing on its own.
    public let interrupted: Bool
    /// Calls made inside this tool (codemode `nestedCalls` or subagent `details.toolCalls`).
    public let nestedCalls: [NestedToolCall]
    /// False when the host truncated a codemode call trace (`nestedCalls.complete == false`).
    public let nestedCallsComplete: Bool

    public init(
        label: ToolStepLabel,
        input: String,
        isCommand: Bool = false,
        counts: StepCount? = nil,
        tail: String? = nil,
        waitsForRoom: Bool = false,
        durationMs: Int? = nil,
        thoughts: [Thought] = [],
        receipt: ToolReceipt? = nil,
        interrupted: Bool = false,
        nestedCalls: [NestedToolCall] = [],
        nestedCallsComplete: Bool = true
    ) {
        self.label = label
        self.input = input
        self.isCommand = isCommand
        self.counts = counts
        self.tail = tail
        self.waitsForRoom = waitsForRoom
        self.durationMs = durationMs
        self.thoughts = thoughts
        self.receipt = receipt
        self.interrupted = interrupted
        self.nestedCalls = nestedCalls
        self.nestedCallsComplete = nestedCallsComplete
    }

    public var thought: String { thoughts.map(\.text).joined(separator: "\n\n") }
    public var thoughtMs: Int? {
        let ms = thoughts.compactMap(\.durationMs).reduce(0, +)
        return ms > 0 ? ms : nil
    }
}

/// The words for how long steps and thoughts took.
public enum ProcessLive {
    /// The name of a thought: "Thought for 5s" once it took a second (Desktop `thoughtLabel`).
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
}
