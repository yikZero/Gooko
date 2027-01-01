import Foundation

extension ConversationViewModel {
    /// The entry each shown message begins with, by the message's id.
    var seqByItemId: [String: Int] {
        var seqs: [String: Int] = [:]
        seqs.reserveCapacity(rawState.entries.count * 2)
        for entry in rawState.entries {
            seqs[entry.entryId.isEmpty ? "seq-\(entry.seq)" : entry.entryId] = entry.seq
            seqs["turn-\(entry.seq)"] = entry.seq
            if case .assistant(let reply) = entry, let turn = reply.turn {
                let row = MessageParser.turnRowId(turn)
                if seqs[row] == nil { seqs[row] = entry.seq }
            }
        }
        return seqs
    }

    /// Where a quote of this shown message goes back to: a stored message, and of a turn its last words, not the steps
    /// before them (as `quotedSeq` on the desktop). None for a message still being written or sent.
    func quotedSeq(itemId: String) -> Int? {
        guard let first = seqByItemId[itemId] else { return nil }
        var seq = first
        for entry in rawState.entries.drop(while: { $0.seq < first }) {
            switch entry {
            case .toolResult, .hidden: continue
            case .assistant(let turn):
                let says = turn.parts.contains {
                    if case .text(let text, _) = $0 { !text.allSatisfy(\.isWhitespace) } else { false }
                }
                if says { seq = turn.seq }
            default: return seq
            }
        }
        return seq
    }

    /// Maps any stored entry `seq` to the `DisplayItem.id` containing (or nearest to) it for search jump scrolling.
    public func displayItemId(containingSeq targetSeq: Int) -> String? {
        guard !displayItems.isEmpty, !rawState.entries.isEmpty else { return nil }
        let seqByEntryId = seqByItemId
        var itemMinSeqs: [(id: String, minSeq: Int)] = []
        itemMinSeqs.reserveCapacity(displayItems.count)
        for item in displayItems {
            let baseId = item.id
            if let seq = seqByEntryId[baseId] {
                itemMinSeqs.append((item.id, seq))
            }
        }
        guard !itemMinSeqs.isEmpty else { return displayItems.last?.id }
        var bestId = itemMinSeqs[0].id
        var bestDist = abs(targetSeq - itemMinSeqs[0].minSeq)
        for i in itemMinSeqs.indices {
            let cur = itemMinSeqs[i]
            let nextStart = i + 1 < itemMinSeqs.count ? itemMinSeqs[i + 1].minSeq : Int.max
            if targetSeq >= cur.minSeq && targetSeq < nextStart {
                return cur.id
            }
            let dist = abs(targetSeq - cur.minSeq)
            if dist < bestDist {
                bestDist = dist
                bestId = cur.id
            }
        }
        return bestId
    }
}
