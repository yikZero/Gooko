// A turn its person wrote into before it had said anything is no reply of its own: opened again, it was a bare "Worked for
// 10s" between their two messages. Its steps go under the reply that came. Desktop: `joinWordlessTurns`.

extension ChatRow {
    /// `places`: in which row each turn was drawn, by their ids. What is on screen stays as its reader has it: a turn is
    /// not taken out of its row, and a row gets no steps from an older page. The chat opened again starts anew.
    /// `joined`: the turns that went into another, by that one's id.
    static func joinWordlessTurns(
        _ items: [DisplayItem], places: [String: String]
    ) -> (items: [DisplayItem], joined: [String: [String]]) {
        var out: [DisplayItem] = []
        var joined: [String: [String]] = [:]
        /// Where in `out` a turn stands that said nothing, with only their messages after it so far.
        var waiting: Int?
        var waitingPlace: String?
        for item in items {
            guard
                case .assistant(
                    let id, var segments, var images, let stop, let files, var took, let todo, let at, let asks,
                    let facts) =
                    item
            else {
                if case .user = item {} else { waiting = nil }
                out.append(item)
                continue
            }
            if let index = waiting, waitingPlace == places[id],
                case .assistant(let earlier, let steps, let earlierImages, _, _, let earlierTook, _, _, _, _) = out[
                    index]
            {
                out.remove(at: index)
                joined[id] = (joined.removeValue(forKey: earlier) ?? []) + [earlier]
                segments = join(steps, segments)
                images = earlierImages + images
                took = took.map { $0 + (earlierTook ?? 0) }
            }
            let turn = DisplayItem.assistant(
                id: id, segments: segments, toolImages: images, stop: stop, files: files, durationMs: took, todo: todo,
                timestampMs: at, asks: asks, facts: facts)
            // One that something other than its person woke says so over its steps: it stays there with them.
            let woken = if case .trigger = out.last { true } else { out.last.flatMap(wakeUp) != nil }
            waiting = !woken && saidNothing(turn) ? out.count : nil
            waitingPlace = places[id]
            out.append(turn)
        }
        return (out, joined)
    }

    /// The steps of both that meet are one row of steps, as in one turn.
    private static func join(_ earlier: [TurnSegment], _ later: [TurnSegment]) -> [TurnSegment] {
        guard case .process(_, let before) = earlier.last, case .process(let id, let after) = later.first else {
            return earlier + later
        }
        return earlier.dropLast() + [.process(id: id, steps: before + after)] + later.dropFirst()
    }

    /// Only steps, all of them done: nothing written, asked or stopped.
    private static func saidNothing(_ item: DisplayItem) -> Bool {
        guard case .assistant(_, let segments, _, let stop, _, _, _, _, let asks, let facts) = item, stop == nil,
            !asks.asked,
            !segments.isEmpty, !facts.isCut
        else { return false }
        return segments.allSatisfy { segment in
            guard case .process(_, let steps) = segment else { return false }
            return !steps.contains { if case .tool(_, _, _, _, _, true, _) = $0 { true } else { false } }
        }
    }
}
