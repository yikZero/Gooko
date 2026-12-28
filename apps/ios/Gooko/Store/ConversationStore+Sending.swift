import Foundation

/// A message on its way (`ConversationViewModel.outgoing`, `ConversationViewModel.queueing`).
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
            answers: answers, trigger: trigger, quote: quote, createdAt: 0)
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

    /// Drawn from now on where the host will list it: at the tail when it starts a turn here, else in the dock, behind the
    /// turn or the message that is there.
    public func addSending(
        key: String, text: String, files: [FileObject], quote: MessageQuote? = nil, answers: [AnsweredItem] = []
    ) {
        sending.append(
            SendingMessage(
                key: key, mode: sendStartsTurn ? "prompt" : "follow_up", text: text, files: files, answers: answers,
                quote: quote))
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
                    details: item.details, trigger: item.trigger, answers: item.answers ?? [], quote: item.quote)
        }
        let waiting = host + unlisted.filter { $0.mode == "prompt" }
        guard !waiting.isEmpty else { return [] }
        let there = arrivedKeys
        return waiting.filter { !there.contains($0.key) }
    }

    /// What waits to be queued, as the dock shows it (the agent does not have it yet: nothing to edit), oldest first:
    /// what the host holds, then this device's it has not listed yet.
    var queueing: [QueuedMessage] {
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
        Set(queuedMessages.map(\.id)).union(rawState.entries.compactMap(\.commandKey))
    }
}
