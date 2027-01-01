import Foundation

/// A message on its way, or waiting for the model to read it (`ConversationViewModel.outgoing`, `.queueing`, `.steers`).
public struct SendingMessage: Sendable, Equatable {
    public let key: String
    /// Where it waits, as the host will say (`HandoffMessage.mode`).
    var mode = "prompt"
    public let text: String
    public let files: [FileObject]
    /// An assistant's message the host holds (`HandoffMessage.sender`).
    var sender: QueuedSender? = nil
    var said: [String]? = nil
    var details: InputDetails? = nil
    /// Set when it is Gooko waking the agent, not a message (`HandoffMessage.trigger`).
    var trigger: SystemTrigger? = nil
    var answers: [AnsweredItem] = []
    var quote: MessageQuote? = nil
    /// As the host will say (`QueuedMessage.ownWords`).
    var ownWords = false

    /// How it is drawn until the stored message replaces it.
    public var item: DisplayItem {
        if let trigger {
            // No turn took it in yet: a line of its own.
            return .trigger(
                id: "sending-\(key)",
                trigger: SystemTriggerItem(
                    id: "sending-\(key)", line: trigger.line, jobs: details?.jobs ?? [], body: trigger.body,
                    absorbable: false))
        }
        return .user(
            id: "sending-\(key)", text: text, files: files, answers: answers, sender: sender, quote: quote, said: said)
    }

    /// As the dock shows it (`HandoffMessage.asQueued`). A queue shows no times: the host's own comes with its list.
    var asQueued: QueuedMessage {
        QueuedMessage(
            id: key, mode: mode, text: text, files: files, sender: sender, intent: nil, details: details,
            answers: answers, trigger: trigger, ownWords: ownWords, quote: quote, createdAt: 0)
    }

    /// The conversation is compacted for it; what is sent after it waits for that.
    var isCompaction: Bool {
        text.split(maxSplits: 1, whereSeparator: \.isWhitespace).first == "/compact"
    }
}

extension SendingMessage {
    /// One of the agent's queue, under the key it was sent with: it stays the same row.
    init(_ queued: QueuedMessage) {
        self.init(
            key: queued.id, mode: queued.mode, text: queued.text, files: queued.files ?? [], sender: queued.sender,
            details: queued.details, trigger: queued.trigger, answers: queued.answers ?? [], quote: queued.quote,
            ownWords: queued.ownWords == true)
    }
}

extension ProjectedEntry {
    /// The key of the command that sent it: a message or a wake-up.
    fileprivate var commandKey: String? {
        switch self {
        case .user(let e): e.key
        case .trigger(let e): e.key
        default: nil
        }
    }
}

extension ConversationViewModel {
    /// Whether a message sent now is the next turn here, not one that waits behind something.
    var sendStartsTurn: Bool {
        !state.isTurnGoing && outgoing.isEmpty && handoff.isEmpty
    }

    /// Drawn from now on where the host will list it: at the tail, or in the dock when it waits (`midTurn`:
    /// `follow_up`) behind the turn or the message that is there.
    func addSending(
        key: String, text: String, files: [FileObject], quote: MessageQuote? = nil, answers: [AnsweredItem] = [],
        midTurn: String = "steer"
    ) {
        guard !sending.contains(where: { $0.key == key }) else { return }
        sending.append(
            SendingMessage(
                key: key, mode: sendStartsTurn ? "prompt" : midTurn, text: text, files: files, answers: answers,
                quote: quote, ownWords: answers.isEmpty))
    }

    /// The host answered: from here on it is the host's, in what it holds, its queue or the conversation, or was not taken.
    public func removeSending(key: String) {
        sending.removeAll { $0.key == key }
    }

    /// A person's Gooko or an assistant: it compacts after a run, shown only while something waits on it.
    var isLongTerm: Bool {
        id == "main" || ConversationIds.isLongTerm(id)
    }

    /// What waits at the tail, oldest first: what the host holds to start a turn (from any device; this device's own as
    /// it drew them), then this device's the host has not listed yet. Not one the host will queue (`queueing`), nor one
    /// that is in the queue or the conversation by now: the command's key says which message is which.
    public var outgoing: [SendingMessage] {
        guard !sending.isEmpty || !handoff.isEmpty else { return [] }
        let mine = Dictionary(sending.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        let host = handoff.filter { $0.mode == "prompt" }.map { item in
            mine[item.key]
                ?? SendingMessage(
                    key: item.key, text: item.text, files: item.files ?? [], sender: item.sender, said: item.said,
                    details: item.details, trigger: item.trigger, answers: item.answers ?? [], quote: item.quote,
                    ownWords: item.ownWords == true)
        }
        let waiting = host + unlisted.filter { $0.mode == "prompt" }
        guard !waiting.isEmpty else { return [] }
        let there = arrivedKeys
        return waiting.filter { !there.contains($0.key) }
    }

    /// Messages for the turn that goes on, which the model has not read yet: at the tail, as the messages they will be.
    /// Oldest first.
    var steers: [SendingMessage] {
        (queue(steers: true) + onTheirWay.filter(\.isSteer)).map(SendingMessage.init)
    }

    /// One of `steers` that its person can still take back: the agent has it, and it is theirs.
    func ownSteer(rowId: String) -> QueuedMessage? {
        queue(steers: true).first { "sending-\($0.id)" == rowId && $0.ownWords == true }
    }

    /// The messages that wait for the turn to end, as the dock shows them.
    var followUps: [QueuedMessage] { queue(steers: false) }

    /// What waits to be one of `followUps` (the agent does not have it yet: nothing to edit).
    var queueing: [QueuedMessage] { onTheirWay.filter { !$0.isSteer } }

    /// The agent's queue without what is in the conversation by now: the host tells of the two one after the other.
    private func queue(steers: Bool) -> [QueuedMessage] {
        let waiting = queuedMessages.filter { $0.isSteer == steers }
        guard !waiting.isEmpty else { return [] }
        let stored = storedKeys
        return waiting.filter { !stored.contains($0.id) }
    }

    /// Bound for the agent's queue, oldest first: what the host holds, then this device's it has not listed yet.
    private var onTheirWay: [QueuedMessage] {
        let mine = unlisted.filter { $0.mode != "prompt" }
        let there = mine.isEmpty ? [] : arrivedKeys
        return handoff.filter { $0.mode != "prompt" }.map(\.asQueued)
            + mine.filter { !there.contains($0.key) }.map(\.asQueued)
    }

    /// This device's own that the host has not listed yet.
    private var unlisted: [SendingMessage] {
        guard !sending.isEmpty else { return [] }
        let listed = Set(handoff.map(\.key))
        return sending.filter { !listed.contains($0.key) }
    }

    /// The commands in the queue or the conversation by now: what sent them is not on its way any more.
    private var arrivedKeys: Set<String> {
        storedKeys.union(queuedMessages.map(\.id))
    }

    /// The commands that sent what is in the conversation.
    var storedKeys: Set<String> { Set(rawState.entries.compactMap(\.commandKey)) }
}
