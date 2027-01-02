import UIKit

// A turn that is over takes other room than while it went on: the line over a plain answer goes, steps fold into their
// head, and under the last words "stopped" comes, or what it was at goes. Who follows the bottom looks at those words, so
// what is around them moves, and not in one frame: what is under them by the list's glide, what is over them by sliding
// down to them. The list cannot do the second. Its offset moves all of it, and these rows alone have a way to go.

extension ChatHistoryController {
    struct TurnEnd {
        let row: String
        /// How far what stands over the last words has to come down to them.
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

    /// Called in the commit that ends the turn, with all of it where it belongs: what stands over the last words is drawn
    /// where it was, and slides to its place. Only its picture does (I14), and it is mounted there: on its way it is
    /// further up than it will be.
    func closeUp(_ end: TurnEnd) {
        // From further than what shows, nothing on screen now would still be there.
        guard end.gapAbove > 0.5, end.gapAbove <= collectionView.bounds.height / 2,
            let index = rows.firstIndex(where: { $0.id == end.row })
        else { return }
        for case let cell as ChatRowCell in collectionView.visibleCells {
            guard let item = collectionView.indexPath(for: cell)?.item else { continue }
            if item < index { cell.layer.comesDown(by: end.gapAbove) }
            if item == index, let words = displayed[end.row]?.lastWords {
                cell.rowView.comesDown(by: end.gapAbove, over: words.top)
            }
        }
    }
}

extension CALayer {
    private static let comingDown = "comesDown"

    /// As the list glides, and added to where the layer is, which may change meanwhile.
    func comesDown(by distance: CGFloat) {
        let way = CASpringAnimation(perceptualDuration: ChatGlideSpring.duration, bounce: 0)
        way.keyPath = "position.y"
        way.isAdditive = true
        way.fromValue = -distance
        way.toValue = 0
        way.duration = way.settlingDuration
        way.preferredFrameRateRange = .messages
        add(way, forKey: Self.comingDown)
    }

    func stopsComingDown() { removeAnimation(forKey: Self.comingDown) }
}
