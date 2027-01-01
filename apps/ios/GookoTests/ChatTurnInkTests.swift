import Testing
import UIKit

@testable import Gooko

/// Where the letters of a turn stand, measured in what is drawn: a line of steps has smaller ones than what was said,
/// and must look as far from the words above it as from those below it, at every size of text.
@Suite("The ink of a turn")
@MainActor
struct ChatTurnInkTests {
    private static let scale: CGFloat = 3

    /// From where to where there is ink in `layout`, each line in points.
    private static func lines(_ layout: ChatRowLayout) -> [ClosedRange<CGFloat>] {
        let (width, height) = (Int(393 * scale), Int(layout.height * scale) + 30)
        var pixels = [UInt8](repeating: 0, count: width * height)
        pixels.withUnsafeMutableBytes { bytes in
            guard
                let ctx = CGContext(
                    data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { return }
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
            ctx.translateBy(x: 0, y: CGFloat(height))
            ctx.scaleBy(x: scale, y: -scale)
            for case .text(let frame, let text) in layout.nodes {
                ctx.saveGState()
                ctx.translateBy(x: frame.minX, y: frame.minY)
                text.draw(in: ctx, clip: nil)
                ctx.restoreGState()
            }
        }
        var found: [ClosedRange<CGFloat>] = []
        var from: Int?
        for y in 0...height {
            let isInked = y < height && pixels[(y * width)..<((y + 1) * width)].contains { $0 < 200 }
            if isInked, from == nil { from = y }
            if !isInked, let start = from {
                found.append(CGFloat(start) / scale...CGFloat(y) / scale)
                from = nil
            }
        }
        return found
    }

    @Test(
        "A line of steps stands in the middle between the words before and after it",
        arguments: [
            UIContentSizeCategory.extraSmall, .large, .extraExtraExtraLarge, .accessibilityLarge,
            .accessibilityExtraExtraExtraLarge,
        ], ["国国", "HH"])
    func stepsInTheMiddle(size: UIContentSizeCategory, letters: String) throws {
        let row = ChatRow.turn(
            [
                .text(id: "a", markdown: letters), .process(id: "p", steps: [.command("c", letters, running: true)]),
                .text(id: "b", markdown: letters),
            ], live: .at(.working(calls: ["c"]), runs: ["c"]))
        let lines = Self.lines(row.drawn(size: size)).suffix(3).map { $0 }
        try #require(lines.count == 3)
        let (above, below) = (lines[1].lowerBound - lines[0].upperBound, lines[2].lowerBound - lines[1].upperBound)
        #expect(abs(above - below) <= above / 12, "\(above)pt above, \(below)pt below")
    }

    @Test(
        "How a turn ended begins where the letters of its other lines do",
        arguments: [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
    func dotsOnTheEdge(size: UIContentSizeCategory) throws {
        let steps: [TurnSegment] = [.process(id: "p", steps: [.command("c")])]
        let rows: [ChatRow] = [
            .turn(steps, stop: .aborted()),
            .turn(steps, stop: .error(errorKind: .overloaded, message: "Busy", raw: "529")),
        ]
        for row in rows {
            let nodes = row.drawn(size: size).nodes
            let at = try #require(nodes.firstIndex { if case .fill(_, _, 1..., _) = $0 { true } else { false } })
            guard case .fill(let dot, _, _, _) = nodes[at], case .text(let words, _) = nodes[at + 1] else {
                Issue.record("A dot and its words")
                return
            }
            let left = dot.minX - ChatMetrics.sideInset
            #expect(left > 0 && left < 1.5)
            #expect(abs(words.minX - ChatMetrics.sideInset - 2 * dot.width) < 0.01)
        }
    }

    enum Head: CaseIterable {
        case counts, hasNoTimeYet, waits, isLong
    }

    @Test(
        "The dots of work stand on the edge, close before words that are whole, and nothing else moves as they go",
        arguments: Head.allCases, [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
    func workBeforeItsWords(head: Head, size: UIContentSizeCategory) throws {
        try L10n.withLanguage(.en) {
            let steps: [TurnSegment] = [.process(id: "p", steps: [.command("c")]), .text(id: "a", markdown: "Done.")]
            let live: LiveTurn = .at(head == .waits ? .asking(callId: "q") : .thinking(part: nil))
            let seconds = head == .hasNoTimeYet ? 0 : head == .isLong ? 35_999 : 12
            let atWork = ChatRow.turn(steps, live: live).drawn(seconds: seconds, size: size).nodes
            let over = ChatRow.turn(steps, ms: 12_000).drawn(size: size).nodes
            guard case .spinner(let mark, let isStill)? = atWork.first, case .text(let words, let text) = atWork[1],
                case .text(let overWords, _)? = over.first, case .symbol(let chevron, _, _, _, _) = over[1]
            else {
                Issue.record("The dots before their words, then words and a chevron")
                return
            }
            #expect(isStill == (head == .waits))
            #expect(!text.isTruncated, "\(text.attributed.string)")
            // Its dots are in the middle of its box.
            let scale = mark.width / ChatThinkingMarkView.boxSide
            let side = ChatThinkingMarkView.gridSide * scale
            let ink = mark.midX - side / 2 - ChatMetrics.sideInset
            #expect(ink > 0 && ink < 1.5)
            #expect(abs(words.minX - ChatMetrics.sideInset - side - 6 * scale) < 0.01)
            #expect(overWords.minX == ChatMetrics.sideInset && words.minY == overWords.minY)
            #expect(abs(mark.midY - chevron.midY) < 0.01)
            #expect(words.maxX <= 393 - ChatMetrics.sideInset)
        }
    }

    @Test("A second that passes moves nothing after it")
    func timeCountsInPlace() {
        let row = ChatRow.turn([.process(id: "p", steps: [.command("c")])], live: .at(.thinking(part: nil)))
        func width(_ seconds: Int) -> CGFloat? {
            for case .text(_, let text) in row.drawn(seconds: seconds).nodes { return text.size.width }
            return nil
        }
        #expect(Set((10...59).map(width)).count == 1)
    }
}
