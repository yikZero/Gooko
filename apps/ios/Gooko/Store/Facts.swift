import Foundation

/// Two or three facts in one line of text ("Task reported back   Worked for 52s"): set apart by room, never by "·"
/// (docs/design-system.md §3). Where each is a view of its own, a stack's spacing does it.
public enum Facts {
    /// As wide as the letters are high, so it grows with them.
    private static let gap = "\u{2003}"

    public static func line(_ facts: [String?]) -> String {
        facts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: gap)
    }

    /// A line as it is read aloud: room is nothing to hear.
    public static func spoken(_ line: String) -> String {
        line.replacingOccurrences(of: gap, with: L10n.t("tool.pairSeparator"))
    }
}
