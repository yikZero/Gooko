import UIKit

// Drawing rows' text ahead of showing them: on the layout task for what is about to be on screen, in the background for
// what scrolling will reach. Only the part of a row near the screen: a long answer drawn whole would push everything
// else out of the renderer's cache. Where the screen will be is what the commit itself goes by (`landing`): a guess of its
// own would draw one part of a long message and show another.

extension ChatHistoryController {
    /// How far beyond the screen rows' text is drawn ahead (texts let go beyond about this far, `ChatBitmapView`).
    nonisolated static let prerenderMargin: CGFloat = 900

    nonisolated static func texts(in layout: ChatRowLayout) -> [ChatTextLayout] {
        layout.nodes.compactMap { node in
            switch node {
            case .text(_, let text): text
            case .code(_, let code): code.text
            default: nil
            }
        }
    }

    /// The row's texts and tables with their frames (row coordinates), those meeting `region` only.
    nonisolated static func drawables(in layout: ChatRowLayout, region: ClosedRange<CGFloat>) -> [(
        frame: CGRect, drawable: ChatDrawable
    )] {
        layout.nodes.compactMap { node -> (CGRect, ChatDrawable)? in
            let item: (CGRect, ChatDrawable)? =
                switch node {
                case .text(let frame, let text): (frame, text)
                case .code(let frame, let code): (frame, code.text)
                case .table(let frame, let table): (frame, table)
                default: nil
                }
            guard let item, item.0.maxY >= region.lowerBound, item.0.minY <= region.upperBound else { return nil }
            return item
        }
    }

    /// What is drawn as one bitmap each in `region` of the row: its texts and tables, and of one too large for a bitmap the
    /// strips there (in `strips`, when that is less). Of those the leading column only: a wide table or code block shows its
    /// left edge first.
    nonisolated static func bitmaps(
        in layout: ChatRowLayout, scale: CGFloat, region: ClosedRange<CGFloat>, strips: ClosedRange<CGFloat>? = nil
    ) -> [ChatDrawable] {
        let near = strips ?? region
        return drawables(in: layout, region: region).flatMap { frame, drawable -> [ChatDrawable] in
            if ChatTextRenderer.fitsBitmap(drawable, scale: scale) { return [drawable] }
            return ChatStrip.strips(for: drawable).filter { strip in
                strip.rect.minX < ChatStrip.tileWidth && frame.minY + strip.rect.maxY >= near.lowerBound
                    && frame.minY + strip.rect.minY <= near.upperBound
            }
        }
    }

    /// The bitmaps on screen or within `prerenderMargin` of it with the list at `y`, but for those already drawn. `tops`:
    /// where each of `layouts` starts. Those on screen come last: drawn last, they are the last the cache lets go.
    func undrawn(_ layouts: [ChatRowLayout?], tops: [CGFloat], at y: CGFloat) -> [ChatDrawable] {
        let bottom = y + collectionView.bounds.height
        let scale = traitCollection.displayScale
        let within = { (low: CGFloat, high: CGFloat) -> [ChatDrawable] in
            zip(layouts, tops).flatMap { layout, top -> [ChatDrawable] in
                guard let layout, top <= high, top + layout.height >= low else { return [] }
                return Self.bitmaps(in: layout, scale: scale, region: (low - top)...(high - top))
            }.filter { ChatTextRenderer.shared.cached($0) == nil }
        }
        let shown = within(y, bottom)
        let ids = Set(shown.map { ObjectIdentifier($0) })
        return within(y - Self.prerenderMargin, bottom + Self.prerenderMargin)
            .filter { !ids.contains(ObjectIdentifier($0)) } + shown
    }

    /// Where a commit that put the list at `y` takes it next: to the row of a jump, or back to the top of a message folded
    /// from its end.
    func placeAfter(
        _ reader: inout ChatReader, rows: [ChatRow], partial: Bool, tops: [CGFloat], heights: [CGFloat], at y: CGFloat
    ) -> CGFloat {
        let frame = { (id: String) -> CGRect? in
            rows.firstIndex { $0.id == id }.map { CGRect(x: 0, y: tops[$0], width: 0, height: heights[$0]) }
        }
        if !partial, let id = reader.jumpTarget.flatMap({ resolvedRowId(for: $0, in: rows) }), let row = frame(id) {
            return jumpPlace(of: row)
        }
        return reader.committed().flatMap(frame).flatMap { revealPlace(of: $0, from: y) } ?? y
    }

    /// In the background, at low priority: what `region` of the row shows (row coordinates).
    func prerender(
        _ layout: ChatRowLayout, scale: CGFloat, region: ClosedRange<CGFloat>, strips: ClosedRange<CGFloat>? = nil
    ) {
        let renderer = ChatTextRenderer.shared
        for bitmap in Self.bitmaps(in: layout, scale: scale, region: region, strips: strips)
        where renderer.cached(bitmap) == nil {
            renderer.render(bitmap, scale: scale, priority: .low)
        }
    }

    /// Nothing on screen is blank in the frame that shows it: what was not drawn ahead is drawn now. For when the list was
    /// just changed or put somewhere. While a finger or a fling moves it, a dropped frame would be worse than a text
    /// that comes a moment later.
    func drawOnScreen() {
        for case let cell as ChatRowCell in collectionView.visibleCells { drawNow(cell.rowView) }
    }

    /// The same for one row, also as a glide brings it on screen: with what shows of it by the end of the glide.
    func drawNow(_ row: ChatRowView) {
        guard !collectionView.isDragging, !collectionView.isDecelerating else { return }
        // A message just sent fades in while its text is drawn.
        if rows.contains(where: { $0.id == row.currentRowId && $0.isAtTail }) { return }
        let shown = collectionView.bounds
        let way = shown.union(shown.offsetBy(dx: 0, dy: scroll.place - shown.minY))
        row.drawNow(in: row.convert(way, from: collectionView))
    }
}
