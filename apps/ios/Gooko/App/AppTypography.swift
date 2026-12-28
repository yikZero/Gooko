import SwiftUI

/// The type of the iPhone app: five sizes, each an Apple text style that grows with Dynamic Type (points at `.large`), and
/// three weights. What a text is decides both, the same on every page:
///
/// - `bodySemibold` (17)     what a page or a card is about, once at its top; the one button across a page
/// - `bodyMedium` (17)       a name with a second line under it
/// - `body` (17)             a row of one line, a field, prose
/// - `row` (16)              what a task or a project is called in a list
/// - `secondary` (15)        the line under a name, the value or count at the end of a row; `secondaryMedium` for a choice,
///                           `secondarySemibold` for a button in a sheet and a name in a chat's bar
/// - `meta` (13)             a hint, a footer, an error; `metaDigits` a time; `metaMedium` a section's heading, a small button
/// - `badge` (12)            a tag, a counter, what stands under a name in a chat's bar; never prose
///
/// The bar's titles are the system's own (17 semibold). `hero` (34) and `code` (22) are for pairing only. The chat's own
/// text is in `ChatTypography`.
public enum GookoFont {
    // 1. Display (34pt)
    public static let hero = Font.largeTitle.weight(.bold)

    /// A digit of the pairing code, in its tile.
    public static let code = Font.title2.weight(.medium).monospacedDigit()

    // 2. Body (17pt — `.body` / `.headline`)
    public static let body = Font.body
    public static let bodyMedium = Font.body.weight(.medium)
    public static let bodySemibold = Font.body.weight(.semibold)
    public static let bodyDigits = Font.body.monospacedDigit()

    // A list of tasks or projects (16pt — `.callout`)
    public static let row = Font.callout

    // 3. Secondary (15pt — `.subheadline`)
    public static let secondary = Font.subheadline
    public static let secondaryMedium = Font.subheadline.weight(.medium)
    public static let secondarySemibold = Font.subheadline.weight(.semibold)
    public static let secondaryMono = Font.subheadline.monospaced()
    public static let secondaryMonoMedium = Font.subheadline.monospaced().weight(.medium)
    public static let secondaryDigits = Font.subheadline.monospacedDigit()

    // 4. Meta (13pt — `.footnote`)
    public static let meta = Font.footnote
    public static let metaMedium = Font.footnote.weight(.medium)
    public static let metaMono = Font.footnote.monospaced()
    public static let metaMonoSemibold = Font.footnote.monospaced().weight(.semibold)
    public static let metaDigits = Font.footnote.monospacedDigit()
    public static let metaDigitsMedium = Font.footnote.monospacedDigit().weight(.medium)

    // 5. Compact Badge (12pt — `.caption`)
    public static let badge = Font.caption
    public static let badgeMedium = Font.caption.weight(.medium)
    public static let badgeSemibold = Font.caption.weight(.semibold)
    public static let badgeMono = Font.caption.monospaced()
    public static let badgeDigits = Font.caption.monospacedDigit()
}
