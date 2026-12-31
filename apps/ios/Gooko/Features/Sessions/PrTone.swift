import SwiftUI

/// The color and the word of each state a pull request shows.
extension PrTone {
    /// The status the color stands for, for VoiceOver.
    var label: String {
        switch self {
        case .open: L10n.t("pr.state.openBadge")
        case .draft: L10n.t("pr.state.draft")
        case .closed: L10n.t("pr.state.closed")
        case .merged: L10n.t("pr.state.merged")
        case .failed: L10n.t("pr.state.failed")
        case .pending: L10n.t("pr.state.pending")
        }
    }

    var color: Color {
        switch self {
        case .open: Color(uiColor: Palette.ok)
        case .draft, .closed, .pending: .muted
        case .merged: Color(uiColor: Palette.merged)
        case .failed: AlertTone.waiting.ink
        }
    }
}

/// "#123" in the PR's status color; of several open ones how many there are.
struct PrNumberLabel: View {
    let pr: ConversationPrSummary
    var font: Font = GookoFont.badgeDigits.weight(.medium)

    var body: some View {
        let tone = pr.shownTone
        let several = pr.open.map { L10n.plural("session.pr.several", count: $0.count) }
        Text(several ?? "#\(String(pr.number))")
            .font(font)
            .strikethrough(tone == .closed)
            .foregroundStyle(tone.color)
            .lineLimit(1)
            .fixedSize()
            .accessibilityLabel(
                several.map { L10n.t("session.pr.severalAccessibility", $0, tone.label) }
                    ?? L10n.t("session.pr.accessibility", String(pr.number), tone.label))
    }
}
