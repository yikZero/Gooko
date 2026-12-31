import CoreText
import UIKit

/// The place of what is drawn into a line before the words it stands for: the mark of a site, a file or a task before a
/// link, an assistant's picture before its name. One rule for all of them, or they do not line up with one another, on
/// one line or on two (the desktop's is `InlineMark`).
enum ChatInlineMark {
    /// From the mark to the words.
    static let trailingGap: CGFloat = 4

    /// The side of a mark that fills its box: a site's, a picture.
    static func side(for font: UIFont) -> CGFloat { round(font.pointSize * 13 / 14 * 2) / 2 }

    /// The middle of a mark is the middle of the capitals and digits; Chinese characters have theirs 0.1 pt lower at 17 pt.
    static func midY(baseline: CGFloat, font: UIFont) -> CGFloat { baseline - font.capHeight / 2 }

    /// The character a mark is drawn over: as wide as the mark and the gap after it.
    static func placeholder(width: CGFloat, attributes: [NSAttributedString.Key: Any]) -> NSAttributedString {
        let tenths = max(10, Int((width * 10).rounded()))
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

    /// Where the room of a mark starts on its line. The caret there is before the gap of the character in front
    /// (`addMarkGap`), so it would not do.
    static func start(of run: CTRun) -> CGFloat {
        var position = CGPoint.zero
        CTRunGetPositions(run, CFRange(location: 0, length: 1), &position)
        return position.x
    }
}
