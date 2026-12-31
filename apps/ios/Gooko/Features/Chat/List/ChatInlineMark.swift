import CoreText
import UIKit

/// The place of what is drawn into a line before the words it stands for: the mark of a site, a file or a task before a
/// link, an assistant's picture before its name. Each stands in the middle of a box, and the box is the same for all of
/// them: words under one another begin in one column whatever is before them (the desktop's is `InlineMark`).
enum ChatInlineMark {
    /// From the box to the words.
    static let trailingGap: CGFloat = 4

    /// The side of the box: a circle fills it, and what is as heavy as that circle fits in it (`ChatLinkIcon.frame`).
    static func side(for font: UIFont) -> CGFloat { round(font.pointSize * 13 / 14 * 2) / 2 }

    /// The middle of the box is the middle of the capitals and digits; Chinese characters have theirs 0.1 pt lower at 17 pt.
    static func midY(baseline: CGFloat, font: UIFont) -> CGFloat { baseline - font.capHeight / 2 }

    static func box(x: CGFloat, baseline: CGFloat, font: UIFont) -> CGRect {
        let side = side(for: font)
        return CGRect(x: x, y: midY(baseline: baseline, font: font) - side / 2, width: side, height: side)
    }

    /// The character a mark is drawn over: as wide as the box and the gap after it.
    static func placeholder(font: UIFont, attributes: [NSAttributedString.Key: Any]) -> NSAttributedString {
        let tenths = max(10, Int((side(for: font) * 10).rounded()))
        var callbacks = CTRunDelegateCallbacks(
            version: kCTRunDelegateVersion1,
            dealloc: { _ in },
            getAscent: { CGFloat(Int(bitPattern: $0)) / 10 * 0.82 },
            getDescent: { CGFloat(Int(bitPattern: $0)) / 10 * 0.18 },
            getWidth: { CGFloat(Int(bitPattern: $0)) / 10 + ChatInlineMark.trailingGap }
        )
        var attributes = attributes
        if let delegate = CTRunDelegateCreate(&callbacks, UnsafeMutableRawPointer(bitPattern: tenths)) {
            attributes[NSAttributedString.Key(kCTRunDelegateAttributeName as String)] = delegate
        }
        return NSAttributedString(string: "\u{FFFC}", attributes: attributes)
    }

    /// Where the box starts on its line. The caret there is before the gap of the character in front
    /// (`addMarkGap`), so it would not do.
    static func start(of run: CTRun) -> CGFloat {
        var position = CGPoint.zero
        CTRunGetPositions(run, CFRange(location: 0, length: 1), &position)
        return position.x
    }
}
