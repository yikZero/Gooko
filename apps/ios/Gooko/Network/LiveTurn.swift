import Foundation

/// The turn that is going on, as the server tells of it (`src/shared/live-turn.ts`). The app draws it and concludes
/// nothing: what is not in here, it does not know.
public struct LiveTurn: Sendable, Equatable {
    /// What is being done: one thing at a time.
    public enum Now: Sendable, Equatable {
        /// Taken, and not at work yet; `queued`: the computer has no room for its agent.
        case starting(queued: Bool)
        /// `part`: the thought being written, when the model lets one be read.
        case thinking(part: String?)
        case saying(part: String)
        /// It writes what a step is to do. `step`: which one, once what it wrote says so.
        case writing(callId: String, name: String, step: ToolStepLabel?)
        case working(calls: [String])
        case asking(callId: String)
        case organizing(reason: String)
        case retrying(attempt: Int, of: Int)
        case stopping
        /// Its model is done. `answered`: it gave its answer, and what is left is Gooko's own.
        case closing(answered: Bool)

        public var isOrganizing: Bool { if case .organizing = self { true } else { false } }
    }

    public enum Clock: Sendable, Equatable {
        /// It goes on since then (ms since 1970, the server's).
        case since(Double)
        /// It stands.
        case stands(ms: Int)
    }

    /// A step without a result yet.
    public struct Step: Sendable, Equatable {
        public enum State: String, Sendable { case waits, runs, over }
        public let state: State
        public let startedAt: Double?
        public let tail: String?
        public let waitsForRoom: Bool

        /// As its line says it: what it prints meanwhile, which comes ten times a second, is for who opens it.
        var withoutOutput: Step {
            Step(
                state: state, startedAt: startedAt, tail: tail?.isEmpty == false ? "" : nil, waitsForRoom: waitsForRoom)
        }
    }

    public struct Part: Sendable, Equatable {
        public let id: String
        public let isThinking: Bool
        public let text: String
    }

    /// As on its entries (`turn`); none before the message it answers is stored.
    public let id: String?
    /// The newest entry from before its run: what came after that is of the same run.
    public let after: Int?
    public let clock: Clock
    public let now: Now
    /// Since when it does that (ms since 1970, the server's).
    public let since: Double
    /// The message being written. Its parts keep their ids once it is stored.
    public var parts: [Part]
    /// By the call's id. A call with neither a result nor a place here does not run.
    public let steps: [String: Step]

    var stepsWithoutOutput: [String: Step] { steps.mapValues(\.withoutOutput) }

    init(
        id: String? = nil, after: Int? = nil, clock: Clock, now: Now, since: Double, parts: [Part] = [],
        steps: [String: Step] = [:]
    ) {
        self.id = id
        self.after = after
        self.clock = clock
        self.now = now
        self.since = since
        self.parts = parts
        self.steps = steps
    }

    /// Nil when there is none, or none this app can read.
    public init?(wire: JSONValue?) {
        guard let wire, let doing = wire["now"], let now = Now(wire: doing), let since = doing["since"]?.doubleValue,
            let clock = Clock(wire: wire["clock"])
        else { return nil }
        id = wire["id"]?.stringValue
        after = wire["after"]?.intValue
        self.clock = clock
        self.now = now
        self.since = since
        parts = (wire["answer"]?["parts"]?.arrayValue ?? []).compactMap { part in
            guard let id = part["id"]?.stringValue, let text = part["text"]?.stringValue else { return nil }
            return Part(id: id, isThinking: part["type"]?.stringValue == "thinking", text: text)
        }
        steps = (wire["steps"]?.objectValue ?? [:]).compactMapValues { step in
            guard let state = step["is"]?.stringValue.flatMap(Step.State.init(rawValue:)) else { return nil }
            return Step(
                state: state, startedAt: step["startedAt"]?.doubleValue, tail: step["tail"]?.stringValue,
                waitsForRoom: step["waitsForRoom"]?.boolValue ?? false)
        }
    }
}

extension LiveTurn.Now {
    fileprivate init?(wire: JSONValue) {
        switch wire["is"]?.stringValue {
        case "starting": self = .starting(queued: wire["queued"]?.boolValue ?? false)
        case "thinking": self = .thinking(part: wire["part"]?.stringValue)
        case "saying":
            guard let part = wire["part"]?.stringValue else { return nil }
            self = .saying(part: part)
        case "writing":
            guard let callId = wire["callId"]?.stringValue, let name = wire["name"]?.stringValue else { return nil }
            self = .writing(callId: callId, name: name, step: ToolStepLabel(wire: wire["step"]))
        case "working": self = .working(calls: (wire["calls"]?.arrayValue ?? []).compactMap(\.stringValue))
        case "asking":
            guard let callId = wire["callId"]?.stringValue else { return nil }
            self = .asking(callId: callId)
        case "organizing": self = .organizing(reason: wire["reason"]?.stringValue ?? "")
        case "retrying":
            guard let attempt = wire["attempt"]?.intValue, let of = wire["of"]?.intValue else { return nil }
            self = .retrying(attempt: attempt, of: of)
        case "stopping": self = .stopping
        case "closing": self = .closing(answered: wire["answered"]?.boolValue ?? false)
        default: return nil
        }
    }
}

extension LiveTurn.Clock {
    fileprivate init?(wire: JSONValue?) {
        if let since = wire?["since"]?.doubleValue {
            self = .since(since)
        } else if let ms = wire?["ms"]?.intValue {
            self = .stands(ms: ms)
        } else {
            return nil
        }
    }
}
