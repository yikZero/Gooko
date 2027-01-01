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
}
