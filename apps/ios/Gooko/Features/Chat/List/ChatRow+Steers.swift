import Foundation

// Messages for the turn that goes on: at the tail from the moment they are sent, above what the turn does next
// (Desktop `PendingSteerBubbles`).

extension ChatRow {
    /// A message not stored yet, or the line of what comes after it.
    var isAtTail: Bool { id.hasPrefix("sending-") || id == "live-next" }

    /// A message to the agent: a bubble, under the person's own words when an assistant handed those on.
    static func userRows(_ item: DisplayItem, gapAbove: CGFloat) -> [ChatRow] {
        guard
            case .user(let id, let text, let files, let answers, let sender, let timestampMs, let quote, let said) =
                item
        else { return [] }
        var kind = ChatRow.Kind.user(text: text, files: files, answers: answers, sender: sender, quote: quote)
        var rows: [ChatRow] = []
        var gap = gapAbove
        if let said, let sender {
            rows = handedOnRows(
                id: id, said: said, files: files, from: sender.name, gapAbove: gap, timestampMs: timestampMs)
            kind = .user(text: text, files: [], answers: answers, sender: sender, quote: quote)
            gap = 18
        }
        return rows + [ChatRow(id: id, kind: kind, gapAbove: gap, timestampMs: timestampMs)]
    }

    /// Whether the answer ends for a message of its person (src/agent/giving-way.ts): not while it runs a tool, or writes
    /// a call. Drawn so from the moment they send it: the thought it breaks off is gone and what comes next is announced
    /// below the message, where both will be a moment later.
    static func givesWay(draft: [TurnSegment], to steers: [SendingMessage]) -> Bool {
        let runsTool = draft.contains { segment in
            guard case .process(_, let steps) = segment else { return false }
            return steps.contains { if case .tool(_, _, _, _, _, true, _) = $0 { true } else { false } }
        }
        return !runsTool && steers.prefix(while: { !$0.isCompaction }).contains(where: \.isOwnWords)
    }

    /// What stays of an answer that gives way: up to its last words, with the thought before them.
    static func lastWords(of draft: [TurnSegment]) -> [TurnSegment] {
        let last = draft.lastIndex { if case .text(_, let words) = $0 { !words.isEmpty } else { false } }
        return Array(draft.prefix(last.map { $0 + 1 } ?? 0))
    }

    /// The messages below the turn (its `draft` included), and with `givesWay` the line of what comes next.
    static func steerRows(
        _ steers: [SendingMessage], after last: DisplayItem?, draft: [TurnSegment], givesWay: Bool
    ) -> [ChatRow] {
        var rows: [ChatRow] = []
        var previous = last
        for item in steers.map(\.item) {
            // The draft is the turn's as well: the first stands as far from it as from an answer.
            let gap = rows.isEmpty && !draft.isEmpty ? 28 : previous.map { gapAbove(item, previous: $0) } ?? 0
            if case .trigger(let id, let trigger) = item {
                rows.append(ChatRow(id: id, kind: .trigger(trigger), gapAbove: gap))
            } else {
                rows += userRows(item, gapAbove: gap)
            }
            previous = item
        }
        if givesWay {
            // Another row than the one that counts the seconds of the turn: those begin again with the message.
            rows.append(ChatRow(id: "live-next", kind: .thinking(), gapAbove: draftGap(after: previous, draft: [])))
        }
        return rows
    }
}

/// The turns the person wrote into while they ran. Each goes on below that message as a new one, and the part above it
/// does not fold while the chat is open: nothing they were reading closes because they spoke.
struct SteeredTurns {
    private(set) var turns: Set<String> = []
    /// Every turn that was the newest at some time.
    private(set) var seen: Set<String> = []
    private var running: String?
    /// They wrote while it ran. A message that waited for its end begins the next turn, and it folds as any other.
    private var asked = false

    mutating func follow(_ items: [DisplayItem], isGenerating: Bool, steers: [SendingMessage]) {
        let newest = items.last { if case .assistant = $0 { true } else { false } }?.id
        if let newest { seen.insert(newest) }
        guard isGenerating else {
            running = nil
            asked = false
            return
        }
        if !steers.isEmpty { asked = true }
        if let running, running == newest, items.last?.id != newest {
            if asked { turns.insert(running) }
            asked = !steers.isEmpty
        }
        running = items.last?.id == newest ? newest : nil
    }
}
