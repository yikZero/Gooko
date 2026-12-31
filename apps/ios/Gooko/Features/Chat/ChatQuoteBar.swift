import SwiftUI

/// What the message being written replies to: one quiet line at the top of the composer card, removed with its cross.
struct ChatQuoteBar: View {
    let quote: MessageQuote
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(icon: .textQuote)
                .font(GookoFont.badgeMedium)
            Text(quote.line)
                .font(GookoFont.meta)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(L10n.t("composer.replyingToA11y", quote.line))
            IconButton(icon: .crossLarge, label: L10n.t("composer.removeQuoteA11y"), onGlass: true, action: onRemove)
                .padding(.vertical, -6)
        }
        .foregroundStyle(.secondary)
        .padding(.leading, 12)
        .frame(minHeight: ComposerMetrics.buttonSize)
        .background(
            Color(.tertiarySystemFill),
            in: RoundedRectangle(cornerRadius: ComposerMetrics.innerRadius, style: .continuous)
        )
        .padding(.horizontal, ComposerMetrics.inset)
        .padding(.top, ComposerMetrics.inset)
    }
}

/// The passage a queued message replies to, over its words.
struct QueuedQuoteLine: View {
    let quote: MessageQuote

    var body: some View {
        HStack(spacing: 4) {
            Image(icon: .textQuote).imageScale(.small)
            Text(quote.line).lineLimit(1)
        }
        .font(GookoFont.badge)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }
}
