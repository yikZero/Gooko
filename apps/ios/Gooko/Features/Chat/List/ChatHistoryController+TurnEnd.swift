import UIKit

// A turn that is over takes other room than while it went on: the line over a plain answer goes, steps fold into their
// head, and under the last words "stopped" comes, or what it was at goes. Who follows the bottom looks at those words, so
// what is around them moves, and not in one frame: what is under them by the list's glide, what is over them by sliding
// down to them. The list cannot do the second. Its offset moves all of it, and these rows alone have a way to go. In a
// conversation that does not fill the screen it is the other way round: what is over the words stays, and they go up.

extension ChatHistoryController {
    struct TurnEnd {
        let row: String
        /// How much closer what stands over the last words is to them now.
        let gapAbove: CGFloat
        /// How far down the row those words end, before and now.
        let bottoms: (was: CGFloat, now: CGFloat)
        /// Something under them came or went.
        let movesBelow: Bool
    }

    /// The turn that went on is over with `newRows`.
    func turnEnd(in newRows: [ChatRow]) -> TurnEnd? {
        guard let id = rows.last(where: \.isLive)?.id, let now = newRows.last(where: { $0.id == id }), !now.isLive,
            let old = displayed[id], let new = preparedLayout(id)
        else { return nil }
        let words: (was: ChatRowLayout.Words, now: ChatRowLayout.Words)
        switch (old.lastWords, new.lastWords) {
        case (let was?, let now?) where was.key == now.key: words = (was, now)
        // It said nothing: all of it is under its top.
        case (nil, nil): words = (.init(key: "", top: 0, bottom: 0), .init(key: "", top: 0, bottom: 0))
        default: return nil
        }
        let below = (new.height - words.now.bottom) - (old.height - words.was.bottom)
        return TurnEnd(
            row: id, gapAbove: words.was.top - words.now.top, bottoms: (words.was.bottom, words.now.bottom),
            movesBelow: abs(below) > 0.5)
    }

    /// Where a row begins on screen.
    func shownTop(of row: String) -> CGFloat? {
        rows.firstIndex { $0.id == row }.flatMap(listLayout.frame).map { $0.minY - collectionView.contentOffset.y }
    }

    /// Called in the commit that ends the turn, with all of it where it belongs: what stands over the last words is drawn
    /// where it was, they as far from it as they were, and both slide to their places. Only their picture does (I14).
    /// `top`: where its row began on screen.
    func closeUp(_ end: TurnEnd, from top: CGFloat) {
        // From further than what shows, nothing on screen now would still be there.
        guard end.gapAbove > 0.5, end.gapAbove <= collectionView.bounds.height / 2,
            let index = rows.firstIndex(where: { $0.id == end.row }), let now = shownTop(of: end.row)
        else { return }
        let over = min(0, max(top - now, -end.gapAbove))
        let rest = over + end.gapAbove
        for case let cell as ChatRowCell in collectionView.visibleCells {
            guard let item = collectionView.indexPath(for: cell)?.item else { continue }
            if item == index {
                cell.rowView.slides(from: over, rest: rest, at: displayed[end.row]?.lastWords?.top ?? 0)
            } else {
                cell.layer.slides(from: item < index ? over : rest)
            }
        }
    }
}

extension CALayer {
    private static let sliding = "slides"

    /// To where it is, as the list glides. Added to that place, which may change meanwhile, and to a slide not over yet.
    func slides(from distance: CGFloat) {
        guard abs(distance) > 0.5 else { return }
        let way = CASpringAnimation(perceptualDuration: ChatGlideSpring.duration, bounce: 0)
        way.keyPath = "position.y"
        way.isAdditive = true
        way.fromValue = distance
        way.toValue = 0
        way.duration = way.settlingDuration
        way.preferredFrameRateRange = .messages
        add(way, forKey: "\(Self.sliding) \(CACurrentMediaTime())")
    }

    func stopsSliding() {
        for key in animationKeys() ?? [] where key.hasPrefix(Self.sliding) { removeAnimation(forKey: key) }
    }
}
