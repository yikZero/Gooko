import Foundation

// MARK: - Protocol v12 Typed ProjectedEntry Union (aligned with src/protocol.ts)

public enum ModelErrorKind: String, Codable, Sendable, Equatable {
    case quota
    case contextLength = "context_length"
    case rateLimit = "rate_limit"
    case overloaded
    case auth
    case timeout
    case network
    case server
    case rejected
}

public enum EntryStop: Codable, Sendable, Equatable {
    case aborted(leakedToolCall: String? = nil)
    case length
    case error(errorKind: ModelErrorKind? = nil, message: String, raw: String)

    private enum CodingKeys: String, CodingKey {
        case kind, leakedToolCall, errorKind, message, raw
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "aborted":
            self = .aborted(
                leakedToolCall: try c.decodeIfPresent(String.self, forKey: .leakedToolCall))
        case "length":
            self = .length
        case "error":
            self = .error(
                errorKind: try c.decodeIfPresent(ModelErrorKind.self, forKey: .errorKind),
                message: try c.decodeIfPresent(String.self, forKey: .message) ?? "",
                raw: try c.decodeIfPresent(String.self, forKey: .raw) ?? ""
            )
        default:
            self = .aborted()
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .aborted(let leakedToolCall):
            try c.encode("aborted", forKey: .kind)
            try c.encodeIfPresent(leakedToolCall, forKey: .leakedToolCall)
        case .length:
            try c.encode("length", forKey: .kind)
        case .error(let errorKind, let message, let raw):
            try c.encode("error", forKey: .kind)
            try c.encodeIfPresent(errorKind, forKey: .errorKind)
            try c.encode(message, forKey: .message)
            try c.encode(raw, forKey: .raw)
        }
    }
}

public struct ProjectedNestedCall: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let summary: String?
    public let argumentsBytes: Int?
    public let status: String
    public let durationMs: Int?
    public let error: String?

    public init(
        id: String,
        name: String,
        summary: String? = nil,
        argumentsBytes: Int? = nil,
        status: String = "ok",
        durationMs: Int? = nil,
        error: String? = nil
    ) {
        self.id = id
        self.name = name
        self.summary = summary
        self.argumentsBytes = argumentsBytes
        self.status = status
        self.durationMs = durationMs
        self.error = error
    }
}

public struct ProjectedNestedCalls: Codable, Sendable, Equatable {
    public let calls: [ProjectedNestedCall]
    public let complete: Bool

    public init(calls: [ProjectedNestedCall], complete: Bool = true) {
        self.calls = calls
        self.complete = complete
    }
}

public enum AssistantPart: Codable, Sendable, Equatable {
    /// `id`: the same while it is written (`LiveTurn.parts`) and once it is stored.
    case thinking(text: String, id: String? = nil)
    case text(text: String, id: String? = nil)
    /// `step` is how the server words the call: the row's verb, what it acted on, what it risks. `thoughts`: those that led
    /// to it, by id.
    case toolCall(
        callId: String, name: String, args: JSONValue, step: ToolStepLabel, questions: [AskQuestion]? = nil,
        thoughts: [String]? = nil, counts: StepCount? = nil)

    private enum CodingKeys: String, CodingKey {
        case type, text, id, callId, name, args, step, questions, thoughts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "thinking":
            self = .thinking(
                text: try c.decodeIfPresent(String.self, forKey: .text) ?? "",
                id: try c.decodeIfPresent(String.self, forKey: .id))
        case "text":
            self = .text(
                text: try c.decodeIfPresent(String.self, forKey: .text) ?? "",
                id: try c.decodeIfPresent(String.self, forKey: .id))
        case "tool_call":
            let name = try c.decode(String.self, forKey: .name)
            self = .toolCall(
                callId: try c.decode(String.self, forKey: .callId),
                name: name,
                args: try c.decodeIfPresent(JSONValue.self, forKey: .args) ?? .null,
                // A call without a readable label is still a row, said by its name.
                step: ToolStepLabel(wire: try c.decodeIfPresent(JSONValue.self, forKey: .step)) ?? .unlabeled(name),
                questions: try c.decodeIfPresent([AskQuestion].self, forKey: .questions),
                thoughts: try c.decodeIfPresent([String].self, forKey: .thoughts),
                counts: try StepCount(ofCall: decoder)
            )
        default:
            self = .text(text: "")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .thinking(let text, let id):
            try c.encode("thinking", forKey: .type)
            try c.encode(text, forKey: .text)
            try c.encodeIfPresent(id, forKey: .id)
        case .text(let text, let id):
            try c.encode("text", forKey: .type)
            try c.encode(text, forKey: .text)
            try c.encodeIfPresent(id, forKey: .id)
        case .toolCall(let callId, let name, let args, let step, let questions, let thoughts, let counts):
            try c.encode("tool_call", forKey: .type)
            try c.encode(callId, forKey: .callId)
            try c.encode(name, forKey: .name)
            try c.encode(args, forKey: .args)
            try c.encode(step, forKey: .step)
            try c.encodeIfPresent(questions, forKey: .questions)
            try c.encodeIfPresent(thoughts, forKey: .thoughts)
            try counts?.encode(to: encoder)
        }
    }
}

/// What a call counts as where several steps are told as one, and the file an `edit` or a `read` is of: the same words for
/// the same file, however the call wrote its path (`src/shared/step-kind.ts`).
public struct StepCount: Codable, Sendable, Equatable {
    /// In the order they are said, whatever came first: what was changed, what was run, what was looked at.
    public enum Kind: String, Codable, Sendable, CaseIterable {
        case edit, command, browser, computer, integration, read, search
    }

    public let kind: Kind
    public let file: String?

    public init(_ kind: Kind, file: String? = nil) {
        self.kind = kind
        self.file = file
    }

    private enum CodingKeys: String, CodingKey { case kind, file }

    /// None for a call that fits no kind, or one that only a newer server knows.
    fileprivate init?(ofCall decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let kind = try c.decodeIfPresent(String.self, forKey: .kind).flatMap(Kind.init(rawValue:)) else {
            return nil
        }
        self.init(kind, file: try c.decodeIfPresent(String.self, forKey: .file))
    }
}

/// Which words of a turn stand for all of it once it is over: those from the part `from` on. `done`: they are its answer,
/// and not only the last thing it said on its way.
public struct TurnReply: Codable, Sendable, Equatable {
    public let from: String
    public let done: Bool

    public init(from: String, done: Bool) {
        self.from = from
        self.done = done
    }
}

/// How a call ended that failed: by itself, or never came to its end, as its person stopped it or its agent died.
public enum ToolEnd: String, Codable, Sendable {
    case failed, stopped, cut
}

public struct ProjectedPeer: Codable, Sendable, Equatable {
    public let id: String
    public let conversationId: String
    public let name: String

    public init(id: String, conversationId: String, name: String) {
        self.id = id
        self.conversationId = conversationId
        self.name = name
    }
}

public struct ProjectedUserEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    /// The key of the command that sent it.
    public let key: String?
    public let timestamp: Double?
    public let text: String
    public let files: [FileObject]?
    public let peer: ProjectedPeer?
    /// On a message of `peer`: what the person wrote to it that led to this, a text for each of their messages. `files`
    /// came with those then, `text` is the assistant's own. Empty when they sent only files.
    public let said: [String]?
    public let answers: [AnsweredItem]?
    /// The passage it replies to.
    public let quote: MessageQuote?

    public init(
        seq: Int,
        id: String,
        key: String? = nil,
        timestamp: Double? = nil,
        text: String,
        files: [FileObject]? = nil,
        peer: ProjectedPeer? = nil,
        said: [String]? = nil,
        answers: [AnsweredItem]? = nil,
        quote: MessageQuote? = nil
    ) {
        self.seq = seq
        self.id = id
        self.key = key
        self.timestamp = timestamp
        self.text = text
        self.files = files
        self.peer = peer
        self.said = said
        self.answers = answers
        self.quote = quote
    }
}

public struct ProjectedAssistantEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let parts: [AssistantPart]
    public let files: [String: FileObject]?
    public let embeddedFileIds: [String]?
    public let todo: String?
    /// How long this message's thinking took, for its first thought, as the server worked it out.
    public let thinkingMs: Int?
    /// How long the turn had taken when this was stored (protocol 17), as the server counts it: a settled turn took what
    /// its last message or result says.
    public let turnMs: Int?
    public let stop: EntryStop?
    public let tooLarge: Bool?
    /// The turn it belongs to: the id of the entry that began it.
    public let turn: String?
    /// As of this entry: the turn's last message or result says it for the turn.
    public let reply: TurnReply?

    public init(
        seq: Int,
        id: String,
        timestamp: Double? = nil,
        parts: [AssistantPart],
        files: [String: FileObject]? = nil,
        embeddedFileIds: [String]? = nil,
        todo: String? = nil,
        thinkingMs: Int? = nil,
        turnMs: Int? = nil,
        stop: EntryStop? = nil,
        tooLarge: Bool? = nil,
        turn: String? = nil,
        reply: TurnReply? = nil
    ) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.parts = parts
        self.files = files
        self.embeddedFileIds = embeddedFileIds
        self.todo = todo
        self.thinkingMs = thinkingMs
        self.turnMs = turnMs
        self.stop = stop
        self.tooLarge = tooLarge
        self.turn = turn
        self.reply = reply
    }
}

public struct ProjectedToolResultEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let callId: String
    public let toolName: String?
    public let isError: Bool
    public let ended: ToolEnd?
    /// How long the call took, as the server worked it out (measured, else from its two stored times): shown as given.
    public let durationMs: Int?
    /// The turn's time so far, as on a message.
    public let turnMs: Int?
    /// What the call changed for good, in a person's own Gooko, joined with what its turn changed of the same thing before.
    public let receipt: ToolReceipt?
    /// An `ask_user` card answered while its turn waited (protocol 14): what was chosen.
    public let answers: [AnsweredItem]?
    public let output: String?
    public let nestedCalls: ProjectedNestedCalls?
    public let files: [ToolFileItem]?
    public let tooLarge: Bool?
    /// As on a message.
    public let reply: TurnReply?

    public init(
        seq: Int,
        id: String,
        timestamp: Double? = nil,
        callId: String,
        toolName: String? = nil,
        isError: Bool = false,
        ended: ToolEnd? = nil,
        durationMs: Int? = nil,
        turnMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        answers: [AnsweredItem]? = nil,
        output: String? = nil,
        nestedCalls: ProjectedNestedCalls? = nil,
        files: [ToolFileItem]? = nil,
        tooLarge: Bool? = nil,
        reply: TurnReply? = nil
    ) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.callId = callId
        self.toolName = toolName
        self.isError = isError
        self.ended = ended
        self.durationMs = durationMs
        self.turnMs = turnMs
        self.receipt = receipt
        self.answers = answers
        self.output = output
        self.nestedCalls = nestedCalls
        self.files = files
        self.tooLarge = tooLarge
        self.reply = reply
    }
}

public struct ProjectedTriggerEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    /// The key of the command that sent it.
    public let key: String?
    public let timestamp: Double?
    public let intent: String
    public let name: String
    public let absorb: Bool
    /// What it says as one line.
    public let line: TriggerLine
    /// What the turn's wake-ups up to this one say together, when it is not the turn's first.
    public let lines: [TriggerLine]?
    /// A job's outcomes are drawn from it, in place of a body.
    public let details: InputDetails?
    public let body: String

    public init(
        seq: Int,
        id: String,
        key: String? = nil,
        timestamp: Double? = nil,
        intent: String,
        name: String,
        absorb: Bool,
        line: TriggerLine? = nil,
        lines: [TriggerLine]? = nil,
        details: InputDetails? = nil,
        body: String
    ) {
        self.seq = seq
        self.id = id
        self.key = key
        self.timestamp = timestamp
        self.intent = intent
        self.name = name
        self.absorb = absorb
        self.line = line ?? .named(name)
        self.lines = lines
        self.details = details
        self.body = body
    }
}

public struct ProjectedNoticeEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let notice: ProjectedNotice

    public init(seq: Int, id: String, timestamp: Double? = nil, notice: ProjectedNotice) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.notice = notice
    }
}

public struct ProjectedCompactionEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let summary: String
    /// Its person asked for it (`/compact`). One without this came by itself, and is a step of the turn it came in.
    public let asked: Bool

    public init(seq: Int, id: String, timestamp: Double? = nil, summary: String, asked: Bool = false) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.summary = summary
        self.asked = asked
    }
}

public enum ProjectedEntry: Codable, Sendable, Equatable, Identifiable {
    case hidden(seq: Int, id: String, timestamp: Double? = nil)
    case user(ProjectedUserEntry)
    case assistant(ProjectedAssistantEntry)
    case toolResult(ProjectedToolResultEntry)
    case trigger(ProjectedTriggerEntry)
    case notice(ProjectedNoticeEntry)
    case compaction(ProjectedCompactionEntry)

    public var id: Int { seq }

    public var seq: Int {
        switch self {
        case .hidden(let seq, _, _): seq
        case .user(let e): e.seq
        case .assistant(let e): e.seq
        case .toolResult(let e): e.seq
        case .trigger(let e): e.seq
        case .notice(let e): e.seq
        case .compaction(let e): e.seq
        }
    }

    public var entryId: String {
        switch self {
        case .hidden(_, let id, _): id
        case .user(let e): e.id
        case .assistant(let e): e.id
        case .toolResult(let e): e.id
        case .trigger(let e): e.id
        case .notice(let e): e.id
        case .compaction(let e): e.id
        }
    }

    public var timestamp: Double? {
        switch self {
        case .hidden(_, _, let ts): ts
        case .user(let e): e.timestamp
        case .assistant(let e): e.timestamp
        case .toolResult(let e): e.timestamp
        case .trigger(let e): e.timestamp
        case .notice(let e): e.timestamp
        case .compaction(let e): e.timestamp
        }
    }

    public var isAssistant: Bool {
        if case .assistant = self { return true }
        return false
    }

    public var isUser: Bool { if case .user = self { true } else { false } }

    private enum CodingKeys: String, CodingKey {
        case seq, id, key, timestamp, kind
        case text, files, peer, said, answers, quote
        case parts, embeddedFileIds, todo, thinkingMs, turnMs, stop, tooLarge, turn, reply
        case callId, toolName, isError, ended, durationMs, receipt, output, nestedCalls
        case intent, name, absorb, line, lines, details, body
        case notice, summary, asked
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let seq = try c.decode(Int.self, forKey: .seq)
        let id = try c.decode(String.self, forKey: .id)
        let timestamp = try c.decodeIfPresent(Double.self, forKey: .timestamp)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "user":
            self = .user(
                ProjectedUserEntry(
                    seq: seq,
                    id: id,
                    key: try c.decodeIfPresent(String.self, forKey: .key),
                    timestamp: timestamp,
                    text: try c.decodeIfPresent(String.self, forKey: .text) ?? "",
                    files: try c.decodeIfPresent([FileObject].self, forKey: .files),
                    peer: try c.decodeIfPresent(ProjectedPeer.self, forKey: .peer),
                    said: try c.decodeIfPresent([String].self, forKey: .said),
                    answers: try c.decodeIfPresent([AnsweredItem].self, forKey: .answers),
                    quote: try c.decodeIfPresent(MessageQuote.self, forKey: .quote)
                ))
        case "assistant":
            self = .assistant(
                ProjectedAssistantEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    parts: try c.decodeIfPresent([AssistantPart].self, forKey: .parts) ?? [],
                    files: try c.decodeIfPresent([String: FileObject].self, forKey: .files),
                    embeddedFileIds: try c.decodeIfPresent([String].self, forKey: .embeddedFileIds),
                    todo: try c.decodeIfPresent(String.self, forKey: .todo),
                    thinkingMs: try c.decodeIfPresent(Int.self, forKey: .thinkingMs),
                    turnMs: try c.decodeIfPresent(Int.self, forKey: .turnMs),
                    stop: try c.decodeIfPresent(EntryStop.self, forKey: .stop),
                    tooLarge: try c.decodeIfPresent(Bool.self, forKey: .tooLarge),
                    turn: try c.decodeIfPresent(String.self, forKey: .turn),
                    reply: try c.decodeIfPresent(TurnReply.self, forKey: .reply)
                ))
        case "tool_result":
            self = .toolResult(
                ProjectedToolResultEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    callId: try c.decode(String.self, forKey: .callId),
                    toolName: try c.decodeIfPresent(String.self, forKey: .toolName),
                    isError: try c.decodeIfPresent(Bool.self, forKey: .isError) ?? false,
                    ended: try c.decodeIfPresent(ToolEnd.self, forKey: .ended),
                    durationMs: try c.decodeIfPresent(Int.self, forKey: .durationMs),
                    turnMs: try c.decodeIfPresent(Int.self, forKey: .turnMs),
                    // A kind of receipt this build does not know is no reason to lose the result.
                    receipt: try? c.decodeIfPresent(ToolReceipt.self, forKey: .receipt),
                    answers: try c.decodeIfPresent([AnsweredItem].self, forKey: .answers),
                    output: try c.decodeIfPresent(String.self, forKey: .output),
                    nestedCalls: try c.decodeIfPresent(ProjectedNestedCalls.self, forKey: .nestedCalls),
                    files: try c.decodeIfPresent([ToolFileItem].self, forKey: .files),
                    tooLarge: try c.decodeIfPresent(Bool.self, forKey: .tooLarge),
                    reply: try c.decodeIfPresent(TurnReply.self, forKey: .reply)
                ))
        case "trigger":
            self = .trigger(
                ProjectedTriggerEntry(
                    seq: seq,
                    id: id,
                    key: try c.decodeIfPresent(String.self, forKey: .key),
                    timestamp: timestamp,
                    intent: try c.decode(String.self, forKey: .intent),
                    name: try c.decodeIfPresent(String.self, forKey: .name) ?? "",
                    absorb: try c.decodeIfPresent(Bool.self, forKey: .absorb) ?? true,
                    line: try c.decodeIfPresent(TriggerLine.self, forKey: .line),
                    lines: try c.decodeIfPresent([TriggerLine].self, forKey: .lines),
                    details: try c.decodeIfPresent(InputDetails.self, forKey: .details),
                    body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
                ))
        case "notice":
            self = .notice(
                ProjectedNoticeEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    notice: try c.decode(ProjectedNotice.self, forKey: .notice)
                ))
        case "compaction":
            self = .compaction(
                ProjectedCompactionEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    summary: try c.decodeIfPresent(String.self, forKey: .summary) ?? "",
                    asked: try c.decodeIfPresent(Bool.self, forKey: .asked) ?? false
                ))
        default:
            self = .hidden(seq: seq, id: id, timestamp: timestamp)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(seq, forKey: .seq)
        try c.encode(entryId, forKey: .id)
        try c.encodeIfPresent(timestamp, forKey: .timestamp)
        switch self {
        case .hidden:
            try c.encode("hidden", forKey: .kind)
        case .user(let e):
            try c.encode("user", forKey: .kind)
            try c.encodeIfPresent(e.key, forKey: .key)
            try c.encode(e.text, forKey: .text)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.peer, forKey: .peer)
            try c.encodeIfPresent(e.said, forKey: .said)
            try c.encodeIfPresent(e.answers, forKey: .answers)
            try c.encodeIfPresent(e.quote, forKey: .quote)
        case .assistant(let e):
            try c.encode("assistant", forKey: .kind)
            try c.encode(e.parts, forKey: .parts)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.embeddedFileIds, forKey: .embeddedFileIds)
            try c.encodeIfPresent(e.todo, forKey: .todo)
            try c.encodeIfPresent(e.thinkingMs, forKey: .thinkingMs)
            try c.encodeIfPresent(e.turnMs, forKey: .turnMs)
            try c.encodeIfPresent(e.stop, forKey: .stop)
            try c.encodeIfPresent(e.tooLarge, forKey: .tooLarge)
            try c.encodeIfPresent(e.turn, forKey: .turn)
            try c.encodeIfPresent(e.reply, forKey: .reply)
        case .toolResult(let e):
            try c.encode("tool_result", forKey: .kind)
            try c.encode(e.callId, forKey: .callId)
            try c.encodeIfPresent(e.toolName, forKey: .toolName)
            try c.encode(e.isError, forKey: .isError)
            try c.encodeIfPresent(e.ended, forKey: .ended)
            try c.encodeIfPresent(e.durationMs, forKey: .durationMs)
            try c.encodeIfPresent(e.turnMs, forKey: .turnMs)
            try c.encodeIfPresent(e.receipt, forKey: .receipt)
            try c.encodeIfPresent(e.answers, forKey: .answers)
            try c.encodeIfPresent(e.output, forKey: .output)
            try c.encodeIfPresent(e.nestedCalls, forKey: .nestedCalls)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.tooLarge, forKey: .tooLarge)
            try c.encodeIfPresent(e.reply, forKey: .reply)
        case .trigger(let e):
            try c.encode("trigger", forKey: .kind)
            try c.encodeIfPresent(e.key, forKey: .key)
            try c.encode(e.intent, forKey: .intent)
            try c.encode(e.name, forKey: .name)
            try c.encode(e.absorb, forKey: .absorb)
            try c.encode(e.line, forKey: .line)
            try c.encodeIfPresent(e.lines, forKey: .lines)
            try c.encodeIfPresent(e.details, forKey: .details)
            try c.encode(e.body, forKey: .body)
        case .notice(let e):
            try c.encode("notice", forKey: .kind)
            try c.encode(e.notice, forKey: .notice)
        case .compaction(let e):
            try c.encode("compaction", forKey: .kind)
            try c.encode(e.summary, forKey: .summary)
            if e.asked { try c.encode(true, forKey: .asked) }
        }
    }
}
