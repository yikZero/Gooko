import Foundation

// MARK: - What a notice entry says (`ProjectedNotice` in src/protocol.ts)

public struct ProjectedNotesFinding: Codable, Sendable, Equatable {
    public let title: String
    public let text: String

    public init(title: String, text: String) {
        self.title = title
        self.text = text
    }
}

public struct ProjectedNotesMember: Codable, Sendable, Equatable {
    public let person: String
    public let assistant: String

    public init(person: String, assistant: String) {
        self.person = person
        self.assistant = assistant
    }
}

public struct ProjectedNotesRest: Codable, Sendable, Equatable {
    public let finding: ProjectedNotesFinding?
    public let member: ProjectedNotesMember?
    public let body: String
    public let preview: String
    public let count: Int
    public let time: String?

    public init(
        finding: ProjectedNotesFinding? = nil,
        member: ProjectedNotesMember? = nil,
        body: String,
        preview: String,
        count: Int,
        time: String? = nil
    ) {
        self.finding = finding
        self.member = member
        self.body = body
        self.preview = preview
        self.count = count
        self.time = time
    }
}

public struct RunResultCard: Codable, Sendable, Equatable {
    public let kind: String
    public let conversationId: String
    public let title: String
    public let state: String
    public let at: Double
    public let reply: String
    public let cut: Bool?
    public let files: [String: FileObject]?
    public let embeddedFileIds: [String]?
    public let galleryIds: [String]?
    public let questions: [String]?
    /// How it is shown, worked out by the server (protocol 17, src/run-card-view.ts).
    public let expanded: Bool?
    public let preview: String?

    public init(
        kind: String = "session",
        conversationId: String,
        title: String,
        state: String,
        at: Double,
        reply: String,
        cut: Bool? = nil,
        files: [String: FileObject]? = nil,
        embeddedFileIds: [String]? = nil,
        galleryIds: [String]? = nil,
        questions: [String]? = nil,
        expanded: Bool? = nil,
        preview: String? = nil
    ) {
        self.kind = kind
        self.conversationId = conversationId
        self.title = title
        self.state = state
        self.at = at
        self.reply = reply
        self.cut = cut
        self.files = files
        self.embeddedFileIds = embeddedFileIds
        self.galleryIds = galleryIds
        self.questions = questions
        self.expanded = expanded
        self.preview = preview
    }
}

public struct ProjectedNotesNotice: Codable, Sendable, Equatable {
    public let count: Int
    public let time: String?
    public let preview: String
    public let body: String
    public let finding: ProjectedNotesFinding?
    public let member: ProjectedNotesMember?
    public let suggestionIds: [String]?
    public let cards: [RunResultCard]?
    public let rest: ProjectedNotesRest?
    /// What the closed ones of `cards` say as one line.
    public let line: TriggerLine?
    /// The turn after it takes it into its head.
    public let absorb: Bool?
    /// What the turn's wake-ups up to this one say together.
    public let lines: [TriggerLine]?

    public init(
        count: Int,
        time: String? = nil,
        preview: String,
        body: String,
        finding: ProjectedNotesFinding? = nil,
        member: ProjectedNotesMember? = nil,
        suggestionIds: [String]? = nil,
        cards: [RunResultCard]? = nil,
        rest: ProjectedNotesRest? = nil,
        line: TriggerLine? = nil,
        absorb: Bool? = nil,
        lines: [TriggerLine]? = nil
    ) {
        self.count = count
        self.time = time
        self.preview = preview
        self.body = body
        self.finding = finding
        self.member = member
        self.suggestionIds = suggestionIds
        self.cards = cards
        self.rest = rest
        self.line = line
        self.absorb = absorb
        self.lines = lines
    }
}

public enum ProjectedNotice: Codable, Sendable, Equatable {
    case routineResult(name: String?, conversationId: String?, body: String)
    case extensionError(extensionPath: String?, event: String?, body: String)
    /// `preview`: the body on one line (protocol 17); the same as `body` when there is nothing more to open.
    case dream(body: String, preview: String? = nil)
    case notes(ProjectedNotesNotice)

    private enum CodingKeys: String, CodingKey {
        case kind, name, conversationId, extensionPath, event, body
        case count, time, preview, finding, member, suggestionIds, cards, rest, line, absorb, lines
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "routine_result":
            self = .routineResult(
                name: try c.decodeIfPresent(String.self, forKey: .name),
                conversationId: try c.decodeIfPresent(String.self, forKey: .conversationId),
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
            )
        case "extension_error":
            self = .extensionError(
                extensionPath: try c.decodeIfPresent(String.self, forKey: .extensionPath),
                event: try c.decodeIfPresent(String.self, forKey: .event),
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
            )
        case "dream":
            self = .dream(
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? "",
                preview: try c.decodeIfPresent(String.self, forKey: .preview)
            )
        default:
            self = .notes(
                ProjectedNotesNotice(
                    count: try c.decodeIfPresent(Int.self, forKey: .count) ?? 1,
                    time: try c.decodeIfPresent(String.self, forKey: .time),
                    preview: try c.decodeIfPresent(String.self, forKey: .preview) ?? "",
                    body: try c.decodeIfPresent(String.self, forKey: .body) ?? "",
                    finding: try c.decodeIfPresent(ProjectedNotesFinding.self, forKey: .finding),
                    member: try c.decodeIfPresent(ProjectedNotesMember.self, forKey: .member),
                    suggestionIds: try c.decodeIfPresent([String].self, forKey: .suggestionIds),
                    cards: try c.decodeIfPresent([RunResultCard].self, forKey: .cards),
                    rest: try c.decodeIfPresent(ProjectedNotesRest.self, forKey: .rest),
                    line: try c.decodeIfPresent(TriggerLine.self, forKey: .line),
                    absorb: try c.decodeIfPresent(Bool.self, forKey: .absorb),
                    lines: try c.decodeIfPresent([TriggerLine].self, forKey: .lines)
                ))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .routineResult(let name, let conversationId, let body):
            try c.encode("routine_result", forKey: .kind)
            try c.encodeIfPresent(name, forKey: .name)
            try c.encodeIfPresent(conversationId, forKey: .conversationId)
            try c.encode(body, forKey: .body)
        case .extensionError(let extensionPath, let event, let body):
            try c.encode("extension_error", forKey: .kind)
            try c.encodeIfPresent(extensionPath, forKey: .extensionPath)
            try c.encodeIfPresent(event, forKey: .event)
            try c.encode(body, forKey: .body)
        case .dream(let body, let preview):
            try c.encode("dream", forKey: .kind)
            try c.encode(body, forKey: .body)
            try c.encodeIfPresent(preview, forKey: .preview)
        case .notes(let n):
            try c.encode("notes", forKey: .kind)
            try c.encode(n.count, forKey: .count)
            try c.encodeIfPresent(n.time, forKey: .time)
            try c.encode(n.preview, forKey: .preview)
            try c.encode(n.body, forKey: .body)
            try c.encodeIfPresent(n.finding, forKey: .finding)
            try c.encodeIfPresent(n.member, forKey: .member)
            try c.encodeIfPresent(n.suggestionIds, forKey: .suggestionIds)
            try c.encodeIfPresent(n.cards, forKey: .cards)
            try c.encodeIfPresent(n.rest, forKey: .rest)
            try c.encodeIfPresent(n.line, forKey: .line)
            try c.encodeIfPresent(n.absorb, forKey: .absorb)
            try c.encodeIfPresent(n.lines, forKey: .lines)
        }
    }
}
