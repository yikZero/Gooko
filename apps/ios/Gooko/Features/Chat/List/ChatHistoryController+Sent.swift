import UIKit

extension ChatHistoryController {
    /// A message the reader just sent rises into place.
    func animateSent(_ inserted: [IndexPath]) {
        guard view.window != nil, !UIAccessibility.isReduceMotionEnabled else { return }
        for indexPath in inserted where rows.indices.contains(indexPath.item) {
            guard case .user = rows[indexPath.item].kind,
                let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell
            else { continue }
            let target = cell.rowView
            target.alpha = 0
            target.transform = CGAffineTransform(translationX: 0, y: 14).scaledBy(x: 0.97, y: 0.97)
            UIView.animate(
                withDuration: 0.24, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0.2,
                options: [.allowUserInteraction]
            ) {
                target.alpha = 1
                target.transform = .identity
            }
        }
    }
}
