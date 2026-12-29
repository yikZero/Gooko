import UIKit

extension ChatHistoryController {
    /// Names the day of the topmost message on screen while the reader scrolls.
    func updateFloatingDatePill(show: Bool) {
        guard show, !rows.isEmpty, collectionView.contentSize.height > collectionView.bounds.height * 0.6 else {
            return
        }
        let topEdge = collectionView.contentOffset.y + collectionView.contentInset.top
        let visibleTop =
            collectionView.indexPathsForVisibleItems
            .sorted { $0.item < $1.item }
            .first { (listLayout.frame(at: $0.item)?.maxY ?? 0) > topEdge }
            ?? collectionView.indexPathsForVisibleItems.min()
        guard let startIdx = visibleTop?.item else { return }
        // Walk nearby rows if the topmost item is a timestamp-less notice/compaction.
        var ts: Double?
        for idx in startIdx..<min(rows.count, startIdx + 6) {
            if let found = rows[idx].timestampMs { ts = found; break }
        }
        if ts == nil {
            for idx in stride(from: startIdx - 1, through: max(0, startIdx - 5), by: -1) {
                if let found = rows[idx].timestampMs { ts = found; break }
            }
        }
        guard let ts else { return }
        guard let text = ChatFloatingDatePill.label(for: ts) else { return floatingDatePill.hideNow() }
        floatingDatePill.show(text: text)
    }
}
